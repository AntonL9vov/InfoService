from cryptography.fernet import Fernet
import pytest

from src.infoservice.security.credentials import CredentialCipher, redact_secret_text


@pytest.fixture
def cipher():
    return CredentialCipher(Fernet.generate_key().decode())


def test_cipher_round_trip_without_plaintext(cipher):
    token = cipher.encrypt("sk-secret-value")

    assert "sk-secret-value" not in token
    assert cipher.decrypt(token) == "sk-secret-value"


def test_cipher_masks_and_redacts_a_key(cipher):
    assert cipher.mask("sk-secret-value") == "sk-…alue"
    assert cipher.redact("request failed: sk-secret-value") == "request failed: sk-…alue"


@pytest.mark.parametrize(
    ("secret", "expected"),
    (
        ("abcd", "…"),
        ("abcde", "…"),
        ("abcdef", "…"),
        ("abcdefg", "…"),
        ("abcdefgh", "abc…efgh"),
    ),
)
def test_cipher_mask_never_reveals_every_character_at_the_cutoff(
    cipher, secret, expected
):
    assert cipher.mask(secret) == expected
    assert secret not in expected


@pytest.mark.parametrize(
    "secret",
    (
        "sk-secret-value",
        "sk_secret_value",
        "AIzaSecretValue",
        "xai-secret-value",
        "gsk_secret_value",
        "hf_secret_value",
    ),
)
def test_cipher_redacts_all_supported_secret_prefixes(cipher, secret):
    message = f"request failed: {secret}"

    redacted = cipher.redact(message)

    assert redacted == f"request failed: {cipher.mask(secret)}"
    assert secret not in redacted


def test_cipher_rejects_an_invalid_fernet_key_without_echoing_it():
    invalid_key = "not-a-fernet-key"

    with pytest.raises(ValueError) as exc:
        CredentialCipher(invalid_key)

    assert invalid_key not in str(exc.value)


def test_redact_secret_text_removes_runtime_and_structured_secrets() -> None:
    text = redact_secret_text(
        "Bearer abc123 password=hunter2 https://user:dbpass@example.test runtime-odd-secret",
        secrets=("runtime-odd-secret",),
    )

    assert "abc123" not in text
    assert "hunter2" not in text
    assert "dbpass" not in text
    assert "runtime-odd-secret" not in text
    assert text.count("[REDACTED]") >= 4


def test_redact_secret_text_removes_environment_credentials_and_diagnostic_dumps() -> None:
    text = redact_secret_text(
        "provider unavailable "
        "TELEGRAM_BOT_TOKEN=telegram-test-token "
        "APP_ENCRYPTION_KEY='fernet-test-key' "
        "DATABASE_URL=postgresql://dbuser:db-password@db.example.test/app "
        "DATABASE_URL 'postgresql://dbuser:db-password@db.example.test/app' "
        "environ({'PATH': '/tmp', 'TELEGRAM_BOT_TOKEN': 'telegram-test-token'}) "
        "Traceback (most recent call last):\n"
        '  File "/tmp/service.py", line 1'
    )

    assert "provider unavailable" in text
    assert "telegram-test-token" not in text
    assert "fernet-test-key" not in text
    assert "postgresql://" not in text
    assert "db-password" not in text
    assert "db.example.test" not in text
    assert "environ(" not in text
    assert "Traceback" not in text
    assert "service.py" not in text


def test_redact_secret_text_removes_unlabeled_database_urls_only() -> None:
    text = redact_secret_text(
        "connection failed at postgresql://dbuser:db-password@db.example.test/app "
        "while requesting https://status.example.test/health"
    )

    assert "postgresql://" not in text
    assert "dbuser" not in text
    assert "db-password" not in text
    assert "db.example.test" not in text
    assert "https://status.example.test/health" in text
