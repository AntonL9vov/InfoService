from __future__ import annotations

from fastapi import APIRouter, Depends
import pytest
from pydantic import BaseModel, Field

from src.infoservice.errors import Conflict, LimitExceeded, NotFound
from src.infoservice.web.dependencies import AuthenticatedDependency, get_authenticated_context


pytestmark = pytest.mark.asyncio


class ValidationPayload(BaseModel):
    name: str = Field(min_length=3)


async def test_error_envelope_does_not_echo_secret(unauthenticated_client):
    """Echoing invalid initData in an auth failure would disclose signed Telegram data."""
    response = await unauthenticated_client.get(
        "/api/v1/bootstrap",
        headers={"Authorization": "tma this-must-not-be-echoed"},
    )

    assert response.status_code == 401
    assert response.json() == {
        "error": {"code": "invalid_telegram_auth", "message": "Откройте Mini App заново"}
    }
    assert "this-must-not-be-echoed" not in response.text


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        (NotFound("safe not found"), 404, "not_found"),
        (LimitExceeded("safe limit"), 409, "limit_exceeded"),
        (Conflict("safe conflict"), 409, "conflict"),
    ],
)
async def test_domain_errors_use_stable_envelopes(api_client, error, status, code):
    """Leaking framework error shapes would make expected domain failures unstable."""
    router = APIRouter(
        dependencies=[Depends(get_authenticated_context, scope="function")]
    )

    @router.get(f"/api/v1/test-{code}")
    async def fail() -> None:
        raise error

    api_client._transport.app.include_router(router)
    response = await api_client.get(f"/api/v1/test-{code}")

    assert response.status_code == status
    assert response.json() == {"error": {"code": code, "message": str(error)}}


async def test_request_validation_errors_are_keyed_by_stable_field_name(api_client):
    """Returning raw Pydantic input values or locations would expose data and hinder inline errors."""
    router = APIRouter(
        dependencies=[Depends(get_authenticated_context, scope="function")]
    )

    @router.post("/api/v1/test-validation")
    async def validate(payload: ValidationPayload) -> dict[str, str]:
        return payload.model_dump()

    api_client._transport.app.include_router(router)
    response = await api_client.post("/api/v1/test-validation", json={"name": "x"})

    assert response.status_code == 422
    assert response.json() == {
        "error": {
            "code": "validation_error",
            "message": "Проверьте введённые данные",
            "fields": {"name": "Некорректное значение"},
        }
    }
    assert '"input"' not in response.text


async def test_unknown_exception_is_generic_and_redacted(api_client, user):
    """Returning repr or text from an unexpected exception would leak secrets."""
    router = APIRouter(
        dependencies=[Depends(get_authenticated_context, scope="function")]
    )

    @router.get("/api/v1/test-unknown")
    async def fail(context: AuthenticatedDependency) -> None:
        raise RuntimeError("database-url-and-secret-key")

    api_client._transport.app.include_router(router)
    response = await api_client.get("/api/v1/test-unknown")

    assert response.status_code == 500
    assert response.json() == {
        "error": {"code": "internal_error", "message": "Не удалось выполнить запрос"}
    }
    assert "database-url-and-secret-key" not in response.text
