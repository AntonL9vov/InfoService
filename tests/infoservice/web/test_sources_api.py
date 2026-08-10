from __future__ import annotations

from copy import deepcopy
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import Report, Source


pytestmark = pytest.mark.asyncio


VALID_CONFIGS = {
    "rss": {
        "name": "Python",
        "url": "https://example.com/feed.xml",
        "enabled": True,
    },
    "telegram": {
        "channel": "python_news",
        "enabled": True,
        "fetch_limit": 20,
    },
    "github": {
        "type": "repo_releases",
        "owner": "pallets",
        "repo": "flask",
        "enabled": True,
    },
    "hackernews": {
        "enabled": True,
        "fetch_top_stories": 30,
        "min_score": 100,
    },
    "reddit": {
        "subreddit": "python",
        "enabled": True,
        "sort": "hot",
        "time_filter": "day",
        "fetch_limit": 25,
        "min_score": 10,
    },
    "google_news": {
        "query": "artificial intelligence",
        "enabled": True,
        "language": "en",
        "country": "US",
        "max_results": 50,
    },
    "gdelt": {
        "query": "AI",
        "enabled": True,
        "mode": "ArtList",
        "max_records": 75,
    },
    "ossinsight": {
        "enabled": True,
        "period": "past_24_hours",
        "languages": ["Python"],
        "keywords": [],
        "min_stars": 5,
        "max_items": 30,
    },
}

DISPLAY_NAMES = {
    "rss": "Python",
    "telegram": "python_news",
    "github": "pallets/flask",
    "hackernews": "Hacker News",
    "reddit": "r/python",
    "google_news": "artificial intelligence",
    "gdelt": "AI",
    "ossinsight": "OSS Insight",
}


def source_payload(source_type: str, *, enabled: bool = True) -> dict[str, object]:
    return {
        "source_type": source_type,
        "enabled": enabled,
        "config": deepcopy(VALID_CONFIGS[source_type]),
    }


@pytest.mark.parametrize("source_type", list(VALID_CONFIGS))
async def test_create_and_list_normalizes_every_available_source_family(
    api_client,
    report: Report,
    source_type: str,
):
    """Skipping metadata validation would store incompatible JSONB for an available family."""
    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources",
        json=source_payload(source_type),
    )

    assert response.status_code == 201
    body = response.json()
    assert body == {
        "id": body["id"],
        "report_id": str(report.id),
        "source_type": source_type,
        "display_name": DISPLAY_NAMES[source_type],
        "enabled": True,
        "config": body["config"],
    }
    assert body["config"]["enabled"] is True
    for key, value in VALID_CONFIGS[source_type].items():
        assert body["config"][key] == value

    listed = await api_client.get(f"/api/v1/reports/{report.id}/sources")
    assert listed.status_code == 200
    assert listed.json() == [body]


@pytest.mark.parametrize(
    ("source_type", "config", "expected_name", "setting_name"),
    [
        (
            "twitter",
            {"users": ["alice_news"], "enabled": True, "mode": "apify", "fetch_limit": 10},
            "@alice_news",
            "enable_twitter",
        ),
        (
            "openbb",
            {
                "name": "Tech",
                "symbols": ["nvda", "MSFT"],
                "enabled": True,
                "provider": "yfinance",
                "fetch_limit": 20,
            },
            "Tech",
            "enable_openbb",
        ),
    ],
)
async def test_optional_source_families_require_their_settings_gate(
    api_client,
    settings,
    report: Report,
    source_type: str,
    config: dict[str, object],
    expected_name: str,
    setting_name: str,
):
    """Accepting an optional family while disabled would create an unexecutable source."""
    payload = {"source_type": source_type, "enabled": True, "config": config}

    unavailable = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )
    assert unavailable.status_code == 422
    assert unavailable.json()["error"]["fields"] == {
        "source_type": "Некорректное значение"
    }

    setattr(settings, setting_name, True)
    available = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )

    assert available.status_code == 201
    assert available.json()["display_name"] == expected_name
    assert available.json()["config"]["enabled"] is True
    if source_type == "openbb":
        assert available.json()["config"]["symbols"] == ["NVDA", "MSFT"]


async def test_optional_source_can_be_disabled_after_its_gate_is_turned_off(
    api_client,
    settings,
    report: Report,
):
    """Blocking disable after a gate change would leave an unavailable source executable."""
    settings.enable_twitter = True
    payload = {
        "source_type": "twitter",
        "enabled": True,
        "config": {
            "users": ["alice_news"],
            "enabled": True,
            "mode": "apify",
            "fetch_limit": 10,
        },
    }
    created = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )
    assert created.status_code == 201
    settings.enable_twitter = False
    payload["enabled"] = False

    disabled = await api_client.patch(
        f"/api/v1/sources/{created.json()['id']}", json=payload
    )

    assert disabled.status_code == 200
    assert disabled.json()["enabled"] is False
    assert disabled.json()["config"]["enabled"] is False
    payload["enabled"] = True
    unavailable_enable = await api_client.patch(
        f"/api/v1/sources/{created.json()['id']}", json=payload
    )
    assert unavailable_enable.status_code == 422


@pytest.mark.parametrize(
    "unsafe_url",
    [
        "http://localhost/private-feed",
        "http://127.0.0.1/feed",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.1/feed",
        "http://[::1]/feed",
    ],
)
async def test_unsafe_rss_host_is_rejected_before_storage(
    api_client,
    report: Report,
    unsafe_url: str,
):
    """Storing a local or non-public literal feed host would preserve an SSRF config."""
    payload = source_payload("rss")
    payload["config"]["url"] = unsafe_url

    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"url": "Некорректное значение"}


async def test_rss_url_userinfo_returns_redacted_field_error(api_client, report: Report):
    """Echoing or storing URL userinfo would expose submitted credentials."""
    unsafe_url = "https://user:secret-value@example.com/private-feed"
    payload = source_payload("rss")
    payload["config"]["url"] = unsafe_url

    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"url": "Некорректное значение"}
    assert "secret-value" not in response.text


async def test_rss_environment_placeholder_is_rejected_before_storage(
    api_client,
    report: Report,
):
    payload = source_payload("rss")
    payload["config"]["url"] = (
        "https://collector.example/feed?token=${TELEGRAM_BOT_TOKEN}"
    )

    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"url": "Некорректное значение"}
    assert "TELEGRAM_BOT_TOKEN" not in response.text


async def test_rss_environment_placeholder_patch_preserves_existing_config(
    api_client,
    report: Report,
):
    created = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )
    payload = source_payload("rss")
    payload["config"]["url"] = (
        "https://collector.example/feed?token=${APP_ENCRYPTION_KEY}"
    )

    rejected = await api_client.patch(
        f"/api/v1/sources/{created.json()['id']}", json=payload
    )
    listed = await api_client.get(f"/api/v1/reports/{report.id}/sources")

    assert rejected.status_code == 422
    assert rejected.json()["error"]["fields"] == {"url": "Некорректное значение"}
    assert listed.json() == [created.json()]


async def test_unknown_config_field_is_rejected_without_echoing_its_value(
    api_client, report: Report
):
    """Ignoring unknown JSONB fields would permit mass assignment and retain submitted secrets."""
    payload = source_payload("rss")
    payload["config"]["api_key"] = "sk-submitted-secret"

    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=payload
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {
        "api_key": "Некорректное значение"
    }
    assert "sk-submitted-secret" not in response.text


async def test_foreign_report_list_and_create_match_absent_report(
    second_user_client,
    report: Report,
):
    """Different foreign and absent responses would reveal another owner's report UUID."""
    foreign_list = await second_user_client.get(
        f"/api/v1/reports/{report.id}/sources"
    )
    absent_list = await second_user_client.get(
        f"/api/v1/reports/{uuid4()}/sources"
    )
    foreign_create = await second_user_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )
    absent_create = await second_user_client.post(
        f"/api/v1/reports/{uuid4()}/sources", json=source_payload("rss")
    )

    assert [
        foreign_list.status_code,
        absent_list.status_code,
        foreign_create.status_code,
        absent_create.status_code,
    ] == [404, 404, 404, 404]
    assert (
        foreign_list.json()
        == absent_list.json()
        == foreign_create.json()
        == absent_create.json()
    )


async def test_foreign_source_patch_and_delete_match_absent_source(
    second_user_client,
    session: AsyncSession,
    report: Report,
):
    """Unscoped source mutation would permit cross-owner edits or disclose source existence."""
    source = Source(
        report_id=report.id,
        source_type="rss",
        display_name="Private feed",
        enabled=True,
        config={
            "name": "Private feed",
            "url": "https://example.com/private.xml",
            "enabled": True,
        },
    )
    session.add(source)
    await session.commit()
    patch = source_payload("rss", enabled=False)

    foreign_patch = await second_user_client.patch(
        f"/api/v1/sources/{source.id}", json=patch
    )
    absent_patch = await second_user_client.patch(
        f"/api/v1/sources/{uuid4()}", json=patch
    )
    foreign_delete = await second_user_client.delete(
        f"/api/v1/sources/{source.id}"
    )
    absent_delete = await second_user_client.delete(
        f"/api/v1/sources/{uuid4()}"
    )

    assert [
        foreign_patch.status_code,
        absent_patch.status_code,
        foreign_delete.status_code,
        absent_delete.status_code,
    ] == [404, 404, 404, 404]
    assert (
        foreign_patch.json()
        == absent_patch.json()
        == foreign_delete.json()
        == absent_delete.json()
    )


async def test_patch_normalizes_config_and_keeps_enabled_column_consistent(
    api_client,
    report: Report,
):
    """Letting config.enabled diverge from the column would make UI and execution disagree."""
    created = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )
    payload = source_payload("rss", enabled=False)
    payload["config"].update(
        name="  Renamed feed  ",
        url="https://example.com/renamed.xml",
        enabled=True,
    )

    changed = await api_client.patch(
        f"/api/v1/sources/{created.json()['id']}", json=payload
    )

    assert changed.status_code == 200
    assert changed.json()["enabled"] is False
    assert changed.json()["config"]["enabled"] is False
    assert changed.json()["config"]["name"] == "Renamed feed"
    assert changed.json()["display_name"] == "Renamed feed"


async def test_patch_rejects_relationship_mass_assignment_and_leaves_source_unchanged(
    api_client,
    report: Report,
):
    """Accepting report_id or user ownership fields on PATCH would move a source across owners."""
    created = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )
    payload = source_payload("rss")
    payload.update(report_id=str(uuid4()), user_id=str(uuid4()))

    response = await api_client.patch(
        f"/api/v1/sources/{created.json()['id']}", json=payload
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {
        "report_id": "Некорректное значение",
        "user_id": "Некорректное значение",
    }
    listed = await api_client.get(f"/api/v1/reports/{report.id}/sources")
    assert listed.json() == [created.json()]


async def test_delete_returns_204_and_removes_source(api_client, report: Report):
    """Returning success without deletion would leave the source active in later executions."""
    created = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )

    deleted = await api_client.delete(f"/api/v1/sources/{created.json()['id']}")
    listed = await api_client.get(f"/api/v1/reports/{report.id}/sources")

    assert deleted.status_code == 204
    assert deleted.content == b""
    assert listed.status_code == 200
    assert listed.json() == []


async def test_thirty_first_source_returns_safe_409(
    api_client,
    session: AsyncSession,
    report: Report,
):
    """Bypassing the repository cap through the API would exceed the product source limit."""
    for index in range(30):
        session.add(
            Source(
                report_id=report.id,
                source_type="rss",
                display_name=f"Feed {index}",
                enabled=True,
                config={
                    "name": f"Feed {index}",
                    "url": f"https://example.com/{index}.xml",
                    "enabled": True,
                },
            )
        )
    await session.commit()

    response = await api_client.post(
        f"/api/v1/reports/{report.id}/sources", json=source_payload("rss")
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "limit_exceeded"
