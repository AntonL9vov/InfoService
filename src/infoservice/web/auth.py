from __future__ import annotations

import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import parse_qsl

from src.infoservice.errors import InfoServiceError


class InvalidTelegramInitData(InfoServiceError):
    """Telegram Mini App authorization could not be verified."""


@dataclass(frozen=True, slots=True)
class TelegramIdentity:
    user_id: int
    language_code: str | None


def validate_init_data(
    init_data: str,
    bot_token: str,
    now: datetime,
    max_age_seconds: int,
) -> TelegramIdentity:
    """Validate signed Telegram Mini App data and return its minimal identity."""
    try:
        parsed_fields = parse_qsl(init_data, keep_blank_values=True, strict_parsing=True)
        fields = dict(parsed_fields)
        if len(fields) != len(parsed_fields):
            raise ValueError
        supplied_hash = fields.pop("hash")
        if not supplied_hash:
            raise ValueError

        secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
        check_string = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
        expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, supplied_hash):
            raise ValueError

        auth_date = int(fields["auth_date"])
        if isinstance(now, datetime) and now.tzinfo is None:
            raise ValueError
        age_seconds = (now.astimezone(timezone.utc) - datetime.fromtimestamp(auth_date, timezone.utc)).total_seconds()
        if age_seconds < -30 or age_seconds > max_age_seconds:
            raise ValueError

        telegram_user = json.loads(fields["user"])
        if not isinstance(telegram_user, dict):
            raise ValueError
        user_id = telegram_user.get("id")
        language_code = telegram_user.get("language_code")
        if type(user_id) is not int or (language_code is not None and not isinstance(language_code, str)):
            raise ValueError
    except (KeyError, OSError, OverflowError, TypeError, ValueError, UnicodeError):
        raise InvalidTelegramInitData("Telegram authorization is invalid") from None

    return TelegramIdentity(user_id=user_id, language_code=language_code)
