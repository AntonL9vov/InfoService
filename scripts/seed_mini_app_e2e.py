#!/usr/bin/env python3
"""Seed the isolated PostgreSQL database used by Mini App browser tests."""

from __future__ import annotations

import argparse
import asyncio
import os

from sqlalchemy import text
from sqlalchemy.engine import make_url

from src.infoservice.db.repositories.users import UserRepository
from src.infoservice.db.session import create_session_factory


TELEGRAM_USER_ID = 424242
TIMEZONE = "Europe/Moscow"


def test_database_url(parser: argparse.ArgumentParser) -> str:
    database_url = os.getenv("TEST_DATABASE_URL")
    if not database_url:
        parser.error("TEST_DATABASE_URL is required")

    try:
        database_name = make_url(database_url).database
    except Exception:
        parser.error("TEST_DATABASE_URL must contain a database name ending in _test")
    if not database_name or not database_name.endswith("_test"):
        parser.error("TEST_DATABASE_URL must contain a database name ending in _test")
    return database_url


async def seed(database_url: str, *, reset: bool) -> None:
    session_factory = create_session_factory(database_url)
    engine = session_factory.kw["bind"]
    try:
        async with session_factory.begin() as session:
            if reset:
                await session.execute(text("TRUNCATE TABLE users CASCADE"))
            user = await UserRepository(session).get_or_create(
                TELEGRAM_USER_ID,
                TELEGRAM_USER_ID,
                timezone=TIMEZONE,
            )
            user.language = "ru"
            user.timezone = TIMEZONE
    finally:
        await engine.dispose()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Seed the isolated Telegram Mini App E2E database."
    )
    parser.add_argument(
        "--reset",
        action="store_true",
        help="truncate users and all dependent test records before seeding",
    )
    args = parser.parse_args()
    database_url = test_database_url(parser)
    asyncio.run(seed(database_url, reset=args.reset))
    print(f"Seeded Telegram Mini App E2E user {TELEGRAM_USER_ID}.")


if __name__ == "__main__":
    main()
