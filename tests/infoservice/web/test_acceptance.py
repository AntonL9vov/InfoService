from __future__ import annotations

from datetime import datetime, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import CredentialStatus, LLMCredential


pytestmark = pytest.mark.asyncio


def valid_report_payload() -> dict[str, object]:
    return {
        "name": "Mini App acceptance",
        "enabled": True,
        "language": "ru",
        "lookback_hours": 24,
        "ai_score_threshold": 7,
        "max_items": 10,
        "categories": ["AI"],
        "exclusions": [],
        "custom_instruction": None,
        "schedule_kind": "daily",
        "schedule_value": "09:00",
        "timezone": "Europe/Moscow",
    }


def valid_rss() -> dict[str, object]:
    return {
        "name": "Python releases",
        "url": "https://example.com/python.xml",
        "enabled": True,
    }


async def test_authenticated_mini_app_settings_journey(
    api_client,
    second_user_client,
    unauthenticated_client,
    session: AsyncSession,
    user,
):
    """Dropping any real auth, ownership, schedule, source, or safe-status boundary breaks the flow."""
    unauthorized = await unauthenticated_client.get("/api/v1/bootstrap")
    assert unauthorized.status_code == 401

    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    assert created.status_code == 201
    report_id = created.json()["id"]

    source = await api_client.post(
        f"/api/v1/reports/{report_id}/sources",
        json={"source_type": "rss", "enabled": True, "config": valid_rss()},
    )
    assert source.status_code == 201
    assert source.json()["display_name"] == "Python releases"

    changed = await api_client.patch(
        f"/api/v1/reports/{report_id}",
        json={
            "schedule_kind": "weekdays",
            "schedule_value": "08:30",
            "timezone": "Europe/Moscow",
        },
    )
    assert changed.status_code == 200
    assert changed.json()["schedule_kind"] == "weekdays"
    assert changed.json()["schedule_value"] == "08:30"
    assert changed.json()["next_run_at"] is not None

    empty_status = await api_client.get("/api/v1/credentials/deepseek")
    assert empty_status.status_code == 200
    assert empty_status.json() == {
        "present": False,
        "key_mask": None,
        "validation_status": None,
        "last_validated_at": None,
    }

    secret_marker = "acceptance-ciphertext-must-never-cross-api"
    session.add(
        LLMCredential(
            user_id=user.id,
            provider="deepseek",
            model="acceptance-model-must-not-cross-api",
            ciphertext=secret_marker.encode(),
            key_mask="sk-…safe",
            validation_status=CredentialStatus.VALID,
            last_validated_at=datetime(2026, 8, 10, 9, 30, tzinfo=timezone.utc),
        )
    )
    await session.commit()

    owned_status = await api_client.get("/api/v1/credentials/deepseek")
    assert owned_status.status_code == 200
    assert set(owned_status.json()) == {
        "present",
        "key_mask",
        "validation_status",
        "last_validated_at",
    }
    assert owned_status.json()["key_mask"] == "sk-…safe"
    assert secret_marker not in owned_status.text
    assert "acceptance-model" not in owned_status.text

    foreign_report = await second_user_client.get(f"/api/v1/reports/{report_id}")
    foreign_sources = await second_user_client.get(
        f"/api/v1/reports/{report_id}/sources"
    )
    foreign_status = await second_user_client.get("/api/v1/credentials/deepseek")
    assert foreign_report.status_code == foreign_sources.status_code == 404
    assert foreign_status.status_code == 200
    assert foreign_status.json() == {
        "present": False,
        "key_mask": None,
        "validation_status": None,
        "last_validated_at": None,
    }
    assert "sk-…safe" not in foreign_status.text

    reopened = await api_client.get(f"/api/v1/reports/{report_id}")
    reopened_sources = await api_client.get(
        f"/api/v1/reports/{report_id}/sources"
    )
    assert reopened.status_code == reopened_sources.status_code == 200
    assert reopened.json()["schedule_kind"] == "weekdays"
    assert reopened.json()["schedule_value"] == "08:30"
    assert [item["display_name"] for item in reopened_sources.json()] == [
        "Python releases"
    ]
