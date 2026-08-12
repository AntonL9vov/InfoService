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
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "apify_api_",
)
_API_KEY_PATTERN = re.compile(
    rf"(?<![A-Za-z0-9_-])(?:{'|'.join(map(re.escape, SECRET_PREFIXES))})[A-Za-z0-9_-]+"
)
_BEARER_PATTERN = re.compile(r"(?i)(bearer\s+)[^\s,;]+")
_SECRET_HEADER_PATTERN = re.compile(
    r"(?ix)(?<![a-z0-9_-])"
    r"(?P<label>[a-z0-9_.-]*(?:authorization|api[_-]?key)[a-z0-9_.-]*)"
    r"(?P<separator>\s*[:=]\s*)"
    r"(?P<value>\[REDACTED\]|\"(?:[^\"\\]|\\.)*\"|'(?:[^'\\]|\\.)*'|[^\r\n}}\]]+)"
)
_SECRET_FIELD_NAME = (
    r"[a-z0-9_.-]*"
    r"(?:password|passwd|pwd|token|secret|credential|authorization|api[_-]?key|private[_-]?key)"
    r"[a-z0-9_.-]*"
)
_SECRET_ASSIGNMENT_PATTERN = re.compile(
    rf"""(?ix)
    (?<![a-z0-9_-])
    (?P<key_prefix>[rubf]{{0,2}})
    (?P<key_quote>["']?)
    (?P<label>{_SECRET_FIELD_NAME})
    (?P=key_quote)
    (?P<separator>\s*[:=]\s*)
    (?P<value>
        \[REDACTED\]
        | [rubf]{{0,2}}"(?:[^"\\]|\\.)*"
        | [rubf]{{0,2}}'(?:[^'\\]|\\.)*'
        | [^\s,;}}\])]+
    )
    """
)
_URL_USERINFO_PATTERN = re.compile(r"(?<=://)([^/@\s:]+):([^/@\s]+)@")
_DATABASE_URL_PATTERN = re.compile(
    r"(?i)(?<![a-z0-9+.-])"
    r"(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis)"
    r"(?:\+[a-z0-9_-]+)?://[^\s<>'\"`]+"
)
_ENV_SECRET_ASSIGNMENT_PATTERN = re.compile(
    r"""(?ix)
    (?<![a-z0-9_-])
    (?P<key_prefix>[rubf]{0,2})
    (?P<key_quote>["']?)
    (?P<label>(?:TELEGRAM_BOT_TOKEN|APP_ENCRYPTION_KEY|DATABASE_URL))
    (?P=key_quote)
    (?P<separator>(?:\s*[:=]\s*|\s+))
    (?P<value>
        \[REDACTED\]
        | [rubf]{0,2}\"(?:[^\"\\]|\\.)*\"
        | [rubf]{0,2}'(?:[^'\\]|\\.)*'
        | [^\s,;}\])]+
    )
    """
)
_ENVIRON_DUMP_PATTERN = re.compile(r"(?is)\benviron\(\{.*\}\)")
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
    text = _DATABASE_URL_PATTERN.sub("[REDACTED]", text)
    text = _ENV_SECRET_ASSIGNMENT_PATTERN.sub(
        _redacted_assignment,
        text,
    )
    text = _TRACEBACK_PATTERN.sub("[REDACTED]", text)
    text = _BEARER_PATTERN.sub(r"\1[REDACTED]", text)
    text = _SECRET_HEADER_PATTERN.sub(_redacted_assignment, text)
    text = _SECRET_ASSIGNMENT_PATTERN.sub(_redacted_assignment, text)
    text = _URL_USERINFO_PATTERN.sub(r"\1:[REDACTED]@", text)
    return _API_KEY_PATTERN.sub("[REDACTED]", text)


def _redacted_assignment(match: re.Match[str]) -> str:
    """Preserve diagnostic structure while replacing the complete field value."""
    value = match["value"]
    replacement = "[REDACTED]"
    quoted = re.fullmatch(
        r"(?is)(?P<prefix>[rubf]{0,2})(?P<quote>[\"']).*(?P=quote)", value
    )
    if quoted:
        replacement = (
            f"{quoted['prefix']}{quoted['quote']}[REDACTED]{quoted['quote']}"
        )
    key_prefix = match.groupdict().get("key_prefix") or ""
    quote = match.groupdict().get("key_quote") or ""
    return (
        f"{key_prefix}{quote}{match['label']}{quote}"
        f"{match['separator']}{replacement}"
    )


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
