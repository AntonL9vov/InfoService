from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated

from fastapi import Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import User
from src.infoservice.db.repositories.users import UserRepository

from .auth import InvalidTelegramInitData, validate_init_data


@dataclass(frozen=True, slots=True)
class AuthenticatedContext:
    session: AsyncSession
    user: User


async def get_authenticated_context(
    request: Request,
    authorization: Annotated[str | None, Header()] = None,
) -> AsyncIterator[AuthenticatedContext]:
    """Authenticate a Mini App request and provide one transactional session."""
    try:
        scheme, init_data = authorization.split(None, maxsplit=1) if authorization is not None else ("", "")
    except ValueError:
        scheme, init_data = "", ""
    if scheme.casefold() != "tma" or not init_data:
        raise InvalidTelegramInitData("Telegram authorization is invalid")

    settings = request.app.state.settings
    identity = validate_init_data(
        init_data,
        settings.telegram_bot_token.get_secret_value(),
        datetime.now(timezone.utc),
        settings.telegram_init_data_max_age_seconds,
    )
    session_factory = request.app.state.session_factory
    async with session_factory() as session:
        try:
            user = await UserRepository(session).get_by_telegram_user_id(identity.user_id)
            yield AuthenticatedContext(session=session, user=user)
            await session.commit()
        except Exception:
            await session.rollback()
            raise


AuthenticatedDependency = Annotated[
    AuthenticatedContext,
    Depends(get_authenticated_context, scope="function"),
]
