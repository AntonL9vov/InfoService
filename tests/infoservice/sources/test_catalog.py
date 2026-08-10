from __future__ import annotations

import pytest

from src.infoservice.settings import Settings
from src.infoservice.sources.catalog import SourceCatalog, SourceValidationError
from src.infoservice.sources.schemas import OSSInsightInput, OpenBBInput, TwitterInput


@pytest.fixture
def settings(monkeypatch) -> Settings:
    monkeypatch.setenv(
        "DATABASE_URL", "postgresql+asyncpg://user:password@localhost/infoservice"
    )
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "telegram-token")
    monkeypatch.setenv(
        "APP_ENCRYPTION_KEY", "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
    )
    return Settings()


def test_optional_sources_follow_capabilities(settings):
    names = {item.type for item in SourceCatalog.available(settings)}
    assert {"rss", "telegram", "hackernews", "github"} <= names
    assert "twitter" not in names
    assert "openbb" not in names


def test_telegram_accepts_only_public_username(settings):
    parsed = SourceCatalog.validate("telegram", {"channel": "@example"}, settings)
    assert parsed.channel == "example"

    with pytest.raises(SourceValidationError):
        SourceCatalog.validate("telegram", {"channel": "https://t.me/+private"}, settings)


def test_catalog_rejects_unknown_input_fields(settings):
    with pytest.raises(SourceValidationError):
        SourceCatalog.validate(
            "rss",
            {"name": "Example", "url": "https://example.com/feed", "unexpected": True},
            settings,
        )


@pytest.mark.parametrize(
    "url",
    [
        "https://collector.example/feed?token=${TELEGRAM_BOT_TOKEN}",
        "https://collector.example/${APP_ENCRYPTION_KEY}",
    ],
)
def test_catalog_rejects_environment_placeholders_in_rss_urls(settings, url):
    """Stored source rows must never select arbitrary worker environment values."""
    with pytest.raises(SourceValidationError):
        SourceCatalog.validate(
            "rss",
            {"name": "Untrusted", "url": url},
            settings,
        )


@pytest.mark.parametrize(
    ("schema", "field", "value"),
    [
        (OSSInsightInput, "languages", [f"lang-{index}" for index in range(101)]),
        (OSSInsightInput, "keywords", ["x" * 129]),
        (TwitterInput, "users", [f"user_{index:03d}" for index in range(101)]),
        (OpenBBInput, "symbols", ["X" * 33]),
    ],
)
def test_source_string_lists_have_count_and_item_limits(schema, field, value):
    payload = {field: value}
    if schema is OpenBBInput:
        payload["name"] = "Watchlist"

    with pytest.raises(ValueError):
        schema.model_validate(payload)
