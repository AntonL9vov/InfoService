from __future__ import annotations

import hashlib
import hmac
import json
import os
from collections.abc import AsyncIterator
from datetime import datetime, timezone
from urllib.parse import urlencode

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import Report, User
from src.infoservice.db.session import create_session_factory
from src.infoservice.settings import Settings
from src.infoservice.web.app import create_app


BOT_TOKEN = "123456:TEST_TOKEN"
ENCRYPTION_KEY = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="


def signed_init_data(telegram_user_id: int, *, language_code: str = "ru") -> str:
    fields = {
        "auth_date": str(int(datetime.now(timezone.utc).timestamp())),
        "query_id": f"query-{telegram_user_id}",
        "user": json.dumps(
            {"id": telegram_user_id, "first_name": "Test", "language_code": language_code},
            separators=(",", ":"),
        ),
    }
    check_string = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    secret = hmac.new(b"WebAppData", BOT_TOKEN.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


@pytest.fixture(scope="session")
def database_url() -> str:
    value = os.getenv("TEST_DATABASE_URL")
    if not value:
        pytest.skip("TEST_DATABASE_URL is required for PostgreSQL web API tests")
    return value


@pytest.fixture
def settings(database_url: str) -> Settings:
    return Settings(
        database_url=database_url,
        telegram_bot_token=BOT_TOKEN,
        app_encryption_key=ENCRYPTION_KEY,
    )


@pytest_asyncio.fixture
async def session(database_url: str) -> AsyncIterator[AsyncSession]:
    session_factory = create_session_factory(database_url)
    try:
        async with session_factory() as database_session:
            await database_session.execute(text("TRUNCATE TABLE users CASCADE"))
            await database_session.commit()
            try:
                yield database_session
            finally:
                await database_session.rollback()
                await database_session.execute(text("TRUNCATE TABLE users CASCADE"))
                await database_session.commit()
    finally:
        await session_factory.kw["bind"].dispose()


@pytest_asyncio.fixture
async def user(session: AsyncSession) -> User:
    item = User(
        telegram_user_id=1001,
        chat_id=1001,
        language="ru",
        timezone="Europe/Moscow",
    )
    session.add(item)
    await session.commit()
    return item


@pytest_asyncio.fixture
async def second_user(session: AsyncSession) -> User:
    item = User(
        telegram_user_id=2002,
        chat_id=2002,
        language="en",
        timezone="UTC",
    )
    session.add(item)
    await session.commit()
    return item


@pytest_asyncio.fixture
async def report(session: AsyncSession, user: User) -> Report:
    item = Report(
        user_id=user.id,
        name="AI digest",
        schedule_kind="daily",
        schedule_value="09:00",
        timezone="Europe/Moscow",
    )
    session.add(item)
    await session.commit()
    return item


async def _client(settings: Settings, telegram_user_id: int | None) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(settings)
    headers = {}
    if telegram_user_id is not None:
        headers["Authorization"] = f"tma {signed_init_data(telegram_user_id)}"
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test", headers=headers) as client:
            yield client
    finally:
        await app.state.session_factory.kw["bind"].dispose()


@pytest_asyncio.fixture
async def api_client(settings: Settings, user: User) -> AsyncIterator[httpx.AsyncClient]:
    async for client in _client(settings, user.telegram_user_id):
        yield client


@pytest_asyncio.fixture
async def second_user_client(settings: Settings, second_user: User) -> AsyncIterator[httpx.AsyncClient]:
    async for client in _client(settings, second_user.telegram_user_id):
        yield client


@pytest_asyncio.fixture
async def unauthenticated_client(settings: Settings) -> AsyncIterator[httpx.AsyncClient]:
    async for client in _client(settings, None):
        yield client
