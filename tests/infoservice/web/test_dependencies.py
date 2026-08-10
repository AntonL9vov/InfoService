from __future__ import annotations

from dataclasses import dataclass
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

from src.infoservice.db.models import User
from src.infoservice.errors import NotFound
from src.infoservice.web.auth import InvalidTelegramInitData, TelegramIdentity
from src.infoservice.web.dependencies import (
    AuthenticatedContext,
    AuthenticatedDependency,
    get_authenticated_context,
)
from src.infoservice.web.errors import install_error_handlers
from src.infoservice.web.routes import api_router
import src.infoservice.web.dependencies as dependencies


@dataclass
class FakeSession:
    commits: int = 0
    rollbacks: int = 0
    commit_error: Exception | None = None

    async def commit(self) -> None:
        self.commits += 1
        if self.commit_error is not None:
            raise self.commit_error

    async def rollback(self) -> None:
        self.rollbacks += 1


class FakeSessionContext:
    def __init__(self, session: FakeSession) -> None:
        self.session = session
        self.closed = False

    async def __aenter__(self) -> FakeSession:
        return self.session

    async def __aexit__(self, exc_type, exc_value, traceback) -> None:
        self.closed = True


class FakeSessionFactory:
    def __init__(self) -> None:
        self.session = FakeSession()
        self.context = FakeSessionContext(self.session)
        self.calls = 0

    def __call__(self) -> FakeSessionContext:
        self.calls += 1
        return self.context


def make_request(session_factory: FakeSessionFactory) -> Request:
    app = FastAPI()
    app.state.settings = SimpleNamespace(
        telegram_bot_token=SimpleNamespace(get_secret_value=lambda: "test-token"),
        telegram_init_data_max_age_seconds=3600,
    )
    app.state.session_factory = session_factory
    return Request({"type": "http", "method": "GET", "path": "/", "headers": [], "app": app})


def install_identity_validator(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        dependencies,
        "validate_init_data",
        lambda *args: TelegramIdentity(user_id=42, language_code="ru"),
    )


@pytest.mark.asyncio
async def test_dependency_accepts_case_insensitive_tma_and_commits_typed_context(monkeypatch):
    """Changing the auth scheme, context type, or success lifecycle breaks this."""
    session_factory = FakeSessionFactory()
    request = make_request(session_factory)
    owner = User(telegram_user_id=42, chat_id=42, timezone="UTC")
    install_identity_validator(monkeypatch)

    class Repository:
        def __init__(self, session) -> None:
            self.session = session

        async def get_by_telegram_user_id(self, telegram_user_id: int) -> User:
            return owner

    monkeypatch.setattr(dependencies, "UserRepository", Repository)
    dependency = get_authenticated_context(request, authorization="TmA signed-init-data")

    context = await anext(dependency)
    with pytest.raises(StopAsyncIteration):
        await anext(dependency)

    assert isinstance(context, AuthenticatedContext)
    assert context.session is session_factory.session
    assert context.user is owner
    assert session_factory.calls == 1
    assert session_factory.session.commits == 1
    assert session_factory.session.rollbacks == 0
    assert session_factory.context.closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize("authorization", [None, "Bearer init-data", "tma", "tma "])
async def test_dependency_rejects_missing_or_malformed_scheme_before_opening_a_session(authorization):
    """Opening a session or accepting a non-TMA scheme breaks unauthenticated requests."""
    session_factory = FakeSessionFactory()

    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid"):
        await anext(get_authenticated_context(make_request(session_factory), authorization=authorization))

    assert session_factory.calls == 0
    assert session_factory.context.closed is False


@pytest.mark.asyncio
async def test_dependency_rolls_back_and_closes_when_existing_owner_is_missing(monkeypatch):
    """Skipping rollback or closing after owner lookup failure breaks transaction safety."""
    session_factory = FakeSessionFactory()
    install_identity_validator(monkeypatch)

    class Repository:
        def __init__(self, session) -> None:
            self.session = session

        async def get_by_telegram_user_id(self, telegram_user_id: int) -> User:
            raise NotFound("Пользователь не найден")

    monkeypatch.setattr(dependencies, "UserRepository", Repository)

    with pytest.raises(NotFound, match="Пользователь не найден"):
        await anext(get_authenticated_context(make_request(session_factory), authorization="tma signed-init-data"))

    assert session_factory.session.commits == 0
    assert session_factory.session.rollbacks == 1
    assert session_factory.context.closed is True


@pytest.mark.asyncio
async def test_dependency_rolls_back_and_closes_when_request_processing_raises(monkeypatch):
    """Committing or retaining the session after request failure breaks transaction safety."""
    session_factory = FakeSessionFactory()
    owner = User(telegram_user_id=42, chat_id=42, timezone="UTC")
    install_identity_validator(monkeypatch)

    class Repository:
        def __init__(self, session) -> None:
            self.session = session

        async def get_by_telegram_user_id(self, telegram_user_id: int) -> User:
            return owner

    monkeypatch.setattr(dependencies, "UserRepository", Repository)
    dependency = get_authenticated_context(make_request(session_factory), authorization="tma signed-init-data")

    assert (await anext(dependency)).user is owner
    with pytest.raises(RuntimeError, match="route failed"):
        await dependency.athrow(RuntimeError("route failed"))

    assert session_factory.session.commits == 0
    assert session_factory.session.rollbacks == 1
    assert session_factory.context.closed is True


def test_commit_failure_finishes_before_asgi_success_response(monkeypatch):
    session_factory = FakeSessionFactory()
    session_factory.session.commit_error = RuntimeError("database commit failed")
    install_identity_validator(monkeypatch)
    owner = User(telegram_user_id=42, chat_id=42, timezone="UTC")

    class Repository:
        def __init__(self, session) -> None:
            self.session = session

        async def get_by_telegram_user_id(self, telegram_user_id: int) -> User:
            return owner

    monkeypatch.setattr(dependencies, "UserRepository", Repository)
    app = FastAPI()
    app.state.settings = SimpleNamespace(
        telegram_bot_token=SimpleNamespace(get_secret_value=lambda: "test-token"),
        telegram_init_data_max_age_seconds=3600,
    )
    app.state.session_factory = session_factory
    install_error_handlers(app)

    @app.post("/write")
    async def write(context: AuthenticatedDependency) -> dict[str, bool]:
        return {"saved": True}

    response = TestClient(app, raise_server_exceptions=False).post(
        "/write",
        headers={"Authorization": "tma signed-init-data"},
    )

    assert response.status_code == 500
    assert response.json() == {
        "error": {
            "code": "internal_error",
            "message": "Не удалось выполнить запрос",
        }
    }
    assert "saved" not in response.text
    assert session_factory.calls == 1
    assert session_factory.session.commits == 1
    assert session_factory.session.rollbacks == 1


def test_all_production_auth_dependencies_use_function_scope_once():
    assert api_router.dependencies == []

    for route in api_router.routes:
        auth_dependencies = [
            dependency
            for dependency in route.dependant.dependencies
            if dependency.call is get_authenticated_context
        ]
        assert len(auth_dependencies) == 1, route.path
        assert auth_dependencies[0].scope == "function", route.path
