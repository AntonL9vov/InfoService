from datetime import datetime, timezone

import pytest

from src.infoservice.web.auth import InvalidTelegramInitData, TelegramIdentity, validate_init_data


VALID = (
    "auth_date=1700000000&query_id=AAEAAAE&"
    "user=%7B%22id%22%3A42%2C%22first_name%22%3A%22Anton%22%2C"
    "%22language_code%22%3A%22ru%22%7D&"
    "hash=8a91acc466d09c17161f4250600e660e0e73ab952fc0145409c678e93becbe10"
)

OUT_OF_RANGE_AUTH_DATE = (
    "auth_date=99999999999999999&query_id=AAEAAAE&"
    "user=%7B%22id%22%3A42%2C%22first_name%22%3A%22Anton%22%2C"
    "%22language_code%22%3A%22ru%22%7D&"
    "hash=246c72bb274322d854b14811273dce1a857c8a7f0723cc5fbfc304873d06eda9"
)


def test_validate_known_init_data_vector():
    """Changing the Telegram HMAC derivation or user extraction breaks this."""
    identity = validate_init_data(
        VALID,
        "123456:TEST_TOKEN",
        datetime.fromtimestamp(1700000100, timezone.utc),
        3600,
    )

    assert identity == TelegramIdentity(user_id=42, language_code="ru")


@pytest.mark.parametrize(
    "payload",
    [
        VALID.replace("%3A42", "%3A43"),
        VALID.replace("hash=8a91", "hash=0a91"),
        VALID.split("&hash=", 1)[0],
        "auth_date=1700000000&hash=" + "0" * 64,
    ],
)
def test_rejects_tampered_or_incomplete_init_data_without_disclosing_it(payload):
    """Accepting tampering or exposing a signed payload would be a security bug."""
    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid") as error:
        validate_init_data(
            payload,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700000100, timezone.utc),
            3600,
        )

    assert payload not in str(error.value)


def test_rejects_expired_and_future_auth_dates():
    """Relaxing expiry or allowing more than thirty seconds of clock skew breaks this."""
    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid"):
        validate_init_data(
            VALID,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700003601, timezone.utc),
            3600,
        )
    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid"):
        validate_init_data(
            VALID,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1699999900, timezone.utc),
            3600,
        )


def test_rejects_a_validly_signed_out_of_range_auth_date_without_leaking_it():
    """Letting platform timestamp conversion exceptions escape breaks safe auth failures."""
    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid") as error:
        validate_init_data(
            OUT_OF_RANGE_AUTH_DATE,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700000100, timezone.utc),
            3600,
        )

    assert OUT_OF_RANGE_AUTH_DATE not in str(error.value)


def test_rejects_duplicate_signed_fields_without_leaking_them():
    """Allowing ambiguous duplicate fields would undermine the signed-data boundary."""
    duplicate_payload = VALID + "&query_id=duplicate"

    with pytest.raises(InvalidTelegramInitData, match="authorization is invalid") as error:
        validate_init_data(
            duplicate_payload,
            "123456:TEST_TOKEN",
            datetime.fromtimestamp(1700000100, timezone.utc),
            3600,
        )

    assert duplicate_payload not in str(error.value)
