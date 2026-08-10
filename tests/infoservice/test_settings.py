import pytest
from pydantic import AnyHttpUrl, ValidationError

from src.infoservice.settings import Settings


@pytest.fixture
def valid_env(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://user:password@localhost/infoservice")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "telegram-token")
    monkeypatch.setenv("APP_ENCRYPTION_KEY", "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=")


def test_settings_require_secrets(monkeypatch):
    for name in ("DATABASE_URL", "TELEGRAM_BOT_TOKEN", "APP_ENCRYPTION_KEY"):
        monkeypatch.delenv(name, raising=False)
    with pytest.raises(ValidationError):
        Settings()


def test_settings_parse_capabilities(monkeypatch, valid_env):
    monkeypatch.setenv("ENABLE_TWITTER", "true")
    settings = Settings()
    assert settings.enable_twitter is True
    assert settings.max_reports_per_user == 5
    assert settings.run_retention_days == 30


def test_settings_reject_invalid_app_encryption_key_at_startup(monkeypatch, valid_env):
    invalid_key = "not-a-fernet-key"
    monkeypatch.setenv("APP_ENCRYPTION_KEY", invalid_key)

    with pytest.raises(ValidationError) as exc:
        Settings()

    assert "APP_ENCRYPTION_KEY must be a valid Fernet key" in str(exc.value)
    assert invalid_key not in str(exc.value)


def test_mini_app_settings_are_optional(monkeypatch, valid_env):
    monkeypatch.delenv("MINI_APP_URL", raising=False)
    monkeypatch.delenv("MINI_APP_ORIGIN", raising=False)

    settings = Settings()

    assert settings.mini_app_url is None
    assert settings.mini_app_origin is None
    assert settings.telegram_init_data_max_age_seconds == 3600


def test_mini_app_settings_parse_http_urls(monkeypatch, valid_env):
    monkeypatch.setenv("MINI_APP_URL", "https://infoservice.pages.dev/app")
    monkeypatch.setenv("MINI_APP_ORIGIN", "https://infoservice.pages.dev")

    settings = Settings()

    assert settings.mini_app_url == AnyHttpUrl("https://infoservice.pages.dev/app")
    assert settings.mini_app_origin == AnyHttpUrl("https://infoservice.pages.dev/")


@pytest.mark.parametrize(
    "mini_app_origin",
    [
        "https://infoservice.pages.dev/mini-app",
        "https://infoservice.pages.dev/?tenant=1",
        "https://infoservice.pages.dev/#fragment",
        "https://user:password@infoservice.pages.dev",
    ],
)
def test_mini_app_origin_rejects_url_components_that_are_not_browser_origins(
    monkeypatch, valid_env, mini_app_origin
):
    monkeypatch.setenv("MINI_APP_ORIGIN", mini_app_origin)

    with pytest.raises(ValidationError, match="MINI_APP_ORIGIN must be an origin URL"):
        Settings()
