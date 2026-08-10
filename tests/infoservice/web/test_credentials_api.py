from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import Mock

import pytest
import pytest_asyncio
from sqlalchemy import event, select

from src.infoservice.db.models import CredentialStatus, LLMCredential, Report
from src.infoservice.llm.deepseek import (
    CredentialVerificationUnavailable,
    DeepSeekVerifier,
    InvalidCredential,
    VerifiedCredential,
)
from src.infoservice.security.credentials import CredentialCipher


pytestmark = pytest.mark.asyncio


@pytest.fixture
def verifier(api_client) -> Mock:
    item = Mock(spec=DeepSeekVerifier)
    item.verify.return_value = VerifiedCredential(
        model_ids=("deepseek-chat", "deepseek-reasoner")
    )
    api_client._transport.app.state.deepseek_verifier = item
    return item


@pytest.fixture
def credential_cipher(settings) -> CredentialCipher:
    return CredentialCipher(settings.app_encryption_key.get_secret_value())


@pytest_asyncio.fixture
async def stored_credential(session, user, credential_cipher) -> LLMCredential:
    item = LLMCredential(
        user_id=user.id,
        provider="deepseek",
        model="deepseek-v4-flash",
        ciphertext=credential_cipher.encrypt("sk-existing-synthetic").encode(),
        key_mask="sk-…etic",
        validation_status=CredentialStatus.VALID,
        last_validated_at=datetime.now(timezone.utc),
    )
    session.add(item)
    await session.commit()
    return item


async def test_put_verifies_encrypts_and_never_returns_plaintext(
    api_client, session, user, verifier, credential_cipher
):
    plaintext = "sk-secret-value"

    response = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": plaintext}
    )

    assert response.status_code == 200
    assert plaintext not in response.text
    stored = await session.scalar(
        select(LLMCredential).where(
            LLMCredential.user_id == user.id,
            LLMCredential.provider == "deepseek",
        )
    )
    assert stored is not None
    assert stored.ciphertext != plaintext.encode()
    assert credential_cipher.decrypt(stored.ciphertext.decode()) == plaintext
    assert response.json() == {
        "present": True,
        "key_mask": stored.key_mask,
        "validation_status": "unknown",
        "last_validated_at": None,
    }


async def test_put_short_key_returns_only_non_secret_mask(
    api_client, session, user, verifier
):
    plaintext = "abcde"

    response = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": plaintext}
    )
    stored = await session.scalar(
        select(LLMCredential).where(
            LLMCredential.user_id == user.id,
            LLMCredential.provider == "deepseek",
        )
    )

    assert response.status_code == 200
    assert plaintext not in response.text
    assert response.json()["key_mask"] == "…"
    assert stored is not None
    assert stored.key_mask == "…"


async def test_put_rejects_oversized_key_before_provider_call(api_client, verifier):
    secret = "s" * 4097

    response = await api_client.put(
        "/api/v1/credentials/deepseek",
        json={"key": secret},
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"key": "Некорректное значение"}
    assert secret not in response.text
    verifier.verify.assert_not_called()


async def test_put_resets_replaced_credential_status_and_enables_owned_reports_only(
    api_client, session, user, second_user, stored_credential, verifier
):
    owned = Report(
        user_id=user.id,
        name="Owned",
        enabled=False,
        schedule_kind="daily",
        schedule_value="09:00",
    )
    foreign = Report(
        user_id=second_user.id,
        name="Foreign",
        enabled=False,
        schedule_kind="daily",
        schedule_value="09:00",
    )
    session.add_all([owned, foreign])
    await session.commit()

    response = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "sk-replacement-synthetic"}
    )
    await session.refresh(owned)
    await session.refresh(foreign)
    await session.refresh(stored_credential)

    assert response.status_code == 200
    assert response.json()["validation_status"] == "unknown"
    assert response.json()["last_validated_at"] is None
    assert stored_credential.validation_status is CredentialStatus.UNKNOWN
    assert stored_credential.last_validated_at is None
    assert owned.enabled is True
    assert foreign.enabled is False


async def test_invalid_key_is_422_and_unavailable_verifier_is_503(api_client, verifier):
    verifier.verify.side_effect = InvalidCredential("sk-invalid-synthetic")
    invalid = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "sk-invalid-synthetic"}
    )

    verifier.verify.side_effect = CredentialVerificationUnavailable(
        "sk-unreachable-synthetic"
    )
    unavailable = await api_client.put(
        "/api/v1/credentials/deepseek", json={"key": "sk-unreachable-synthetic"}
    )

    assert invalid.status_code == 422
    assert invalid.json() == {
        "error": {
            "code": "invalid_credential",
            "message": "Ключ DeepSeek отклонён провайдером",
        }
    }
    assert "sk-invalid-synthetic" not in invalid.text
    assert unavailable.status_code == 503
    assert unavailable.json() == {
        "error": {
            "code": "credential_verification_unavailable",
            "message": "Не удалось проверить ключ. Повторите попытку позже",
        }
    }
    assert "sk-unreachable-synthetic" not in unavailable.text


async def test_delete_disables_owned_reports_only(
    api_client, session, user, second_user, stored_credential
):
    owned = Report(
        user_id=user.id,
        name="Owned",
        enabled=True,
        schedule_kind="daily",
        schedule_value="09:00",
    )
    foreign = Report(
        user_id=second_user.id,
        name="Foreign",
        enabled=True,
        schedule_kind="daily",
        schedule_value="09:00",
    )
    foreign_credential = LLMCredential(
        user_id=second_user.id,
        provider="deepseek",
        model="deepseek-v4-flash",
        ciphertext=b"foreign-encrypted-synthetic",
        key_mask="sk-…eign",
    )
    other_provider = LLMCredential(
        user_id=user.id,
        provider="other-provider",
        model="other-model",
        ciphertext=b"other-encrypted-synthetic",
        key_mask="oth…etic",
    )
    session.add_all([owned, foreign, foreign_credential, other_provider])
    await session.commit()
    stored_credential_id = stored_credential.id
    foreign_credential_id = foreign_credential.id
    other_provider_id = other_provider.id

    response = await api_client.delete("/api/v1/credentials/deepseek")
    await session.refresh(owned)
    await session.refresh(foreign)
    session.expire(stored_credential)
    session.expire(foreign_credential)
    session.expire(other_provider)

    assert response.status_code == 204
    assert response.content == b""
    assert owned.enabled is False
    assert foreign.enabled is True
    assert await session.get(LLMCredential, stored_credential_id) is None
    assert await session.get(LLMCredential, foreign_credential_id) is not None
    assert await session.get(LLMCredential, other_provider_id) is not None


async def test_delete_without_key_is_idempotent_and_does_not_disable_reports(
    api_client, session, report
):
    response = await api_client.delete("/api/v1/credentials/deepseek")
    await session.refresh(report)

    assert response.status_code == 204
    assert response.content == b""
    assert report.enabled is True


async def test_get_returns_only_safe_projected_fields(
    api_client, stored_credential, verifier
):
    statements: list[str] = []
    engine = api_client._transport.app.state.session_factory.kw["bind"].sync_engine

    def capture_statement(connection, cursor, statement, parameters, context, executemany):
        if "llm_credentials" in statement:
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture_statement)
    try:
        response = await api_client.get("/api/v1/credentials/deepseek")
    finally:
        event.remove(engine, "before_cursor_execute", capture_statement)

    assert response.status_code == 200
    assert response.json() == {
        "present": True,
        "key_mask": stored_credential.key_mask,
        "validation_status": "valid",
        "last_validated_at": stored_credential.last_validated_at.isoformat().replace(
            "+00:00", "Z"
        ),
    }
    assert "ciphertext" not in response.text
    assert statements
    assert all("ciphertext" not in statement.casefold() for statement in statements)


async def test_get_absent_and_foreign_credentials_are_not_visible(
    api_client, session, second_user, verifier
):
    session.add(
        LLMCredential(
            user_id=second_user.id,
            provider="deepseek",
            model="deepseek-v4-flash",
            ciphertext=b"foreign-encrypted-synthetic",
            key_mask="sk-…eign",
        )
    )
    await session.commit()

    response = await api_client.get("/api/v1/credentials/deepseek")

    assert response.status_code == 200
    assert response.json() == {
        "present": False,
        "key_mask": None,
        "validation_status": None,
        "last_validated_at": None,
    }
    assert "foreign-encrypted-synthetic" not in response.text
