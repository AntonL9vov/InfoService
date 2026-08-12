from __future__ import annotations

import os

import pytest
import pytest_asyncio
from sqlalchemy import text

from src.infoservice.db.session import create_session_factory


@pytest_asyncio.fixture
async def session_factory():
    database_url = os.getenv("TEST_DATABASE_URL")
    if not database_url:
        pytest.skip("TEST_DATABASE_URL is required for PostgreSQL tests")
    factory = create_session_factory(database_url)
    async with factory.begin() as session:
        await session.execute(text("TRUNCATE TABLE users CASCADE"))
    yield factory
    async with factory.begin() as session:
        await session.execute(text("TRUNCATE TABLE users CASCADE"))
