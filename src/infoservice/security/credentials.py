"""Authenticated encryption and safe display helpers for API credentials."""

from __future__ import annotations

import re

from cryptography.fernet import Fernet


SECRET_PREFIXES = (
    "sk-",
    "sk_",
    "AIza",
    "xai-",
    "gsk_",
    "hf_",
)
_API_KEY_PATTERN = re.compile(
    rf"(?<![A-Za-z0-9_-])(?:{'|'.join(map(re.escape, SECRET_PREFIXES))})[A-Za-z0-9_-]+"
)
_BEARER_PATTERN = re.compile(r"(?i)(bearer\s+)[^\s,;]+")
_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"(?i)\b(password|passwd|token|api[_-]?key|secret)\b(\s*[:=]\s*)([^\s,;]+)"
)
_URL_USERINFO_PATTERN = re.compile(r"(?<=://)([^/@\s:]+):([^/@\s]+)@")
_DATABASE_URL_PATTERN = re.compile(
    r"(?i)\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis)(?:\+[a-z0-9_-]+)?://[^\s,;\]\[}\{<>'\"]+"
)
_ENV_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"""(?ix)
    (?P<label>\b(?:TELEGRAM_BOT_TOKEN|APP_ENCRYPTION_KEY|DATABASE_URL)\b)
    (?P<separator>(?:[\"']?\s*[:=]\s*|\s+))
    (?P<value>
        \"(?:[^\"\\]|\\.)*\"
        | '(?:[^'\\]|\\.)*'
        | [^\s,;}\])]+
    )
    """
)
_ENVIRON_DUMP_PATTERN = re.compile(r"(?is)\benviron\(\{.*?\}\)")
_TRACEBACK_PATTERN = re.compile(r"(?is)\btraceback \(most recent call last\):.*")


def redact_secret_text(value: object, *, secrets: tuple[str, ...] = ()) -> str:
    """Return text safe for user-visible errors and logs.

    Providers occasionally include the supplied Authorization value in an
    exception body.  Prefix matching protects known API-key formats while the
    exact-value replacement protects a runtime BYOK key even if a provider
    uses an unfamiliar key format.
    """
    text = str(value)
    for secret in sorted((item for item in secrets if item), key=len, reverse=True):
        text = text.replace(secret, "[REDACTED]")
    text = _ENVIRON_DUMP_PATTERN.sub("[REDACTED]", text)
    text = _ENV_SECRET_ASSIGNMENT_PATTERN.sub(
        lambda match: f"{match['label']}{match['separator']}[REDACTED]",
        text,
    )
    text = _TRACEBACK_PATTERN.sub("[REDACTED]", text)
    text = _BEARER_PATTERN.sub(r"\1[REDACTED]", text)
    text = _SECRET_ASSIGNMENT_PATTERN.sub(r"\1\2[REDACTED]", text)
    text = _DATABASE_URL_PATTERN.sub("[REDACTED]", text)
    text = _URL_USERINFO_PATTERN.sub(r"\1:[REDACTED]@", text)
    return _API_KEY_PATTERN.sub("[REDACTED]", text)


def validate_fernet_key(encryption_key: str) -> str:
    """Return a valid Fernet key without ever including its value in errors."""
    try:
        Fernet(encryption_key.encode("ascii"))
    except (UnicodeEncodeError, ValueError) as exc:
        raise ValueError("APP_ENCRYPTION_KEY must be a valid Fernet key") from exc
    return encryption_key


class CredentialCipher:
    """Encrypt credentials using the application's Fernet key."""

    def __init__(self, encryption_key: str) -> None:
        self._fernet = Fernet(validate_fernet_key(encryption_key).encode("ascii"))

    def encrypt(self, value: str) -> str:
        return self._fernet.encrypt(value.encode("utf-8")).decode("ascii")

    def decrypt(self, token: str) -> str:
        return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")

    @staticmethod
    def mask(value: str) -> str:
        if len(value) <= 7:
            return "…"
        return f"{value[:3]}…{value[-4:]}"

    def redact(self, value: str) -> str:
        return _API_KEY_PATTERN.sub(lambda match: self.mask(match.group(0)), value)
