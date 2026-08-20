from __future__ import annotations

from datetime import datetime, timezone

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import CredentialStatus, LLMCredential, Report
from src.infoservice.sources.catalog import SourceCatalog


pytestmark = pytest.mark.asyncio


async def test_bootstrap_returns_only_owned_safe_data(api_client, session: AsyncSession, user, second_user, report):
    """Returning another owner's report or any credential secret breaks bootstrap isolation."""
    foreign_report = Report(
        user_id=second_user.id,
        name="Foreign report",
        schedule_kind="daily",
        schedule_value="10:00",
    )
    credential = LLMCredential(
        user_id=user.id,
        provider="deepseek",
        model="deepseek-test",
        ciphertext=b"ciphertext-must-stay-private",
        key_mask="sk-…safe",
        validation_status=CredentialStatus.VALID,
        last_validated_at=datetime(2026, 8, 10, 9, 30, tzinfo=timezone.utc),
    )
    session.add_all([foreign_report, credential])
    await session.commit()

    response = await api_client.get("/api/v1/bootstrap")

    assert response.status_code == 200
    body = response.json()
    assert body["user"] == {
        "telegram_user_id": user.telegram_user_id,
        "language": "ru",
        "timezone": "Europe/Moscow",
    }
    assert [item["id"] for item in body["reports"]] == [str(report.id)]
    assert body["reports"][0]["name"] == "AI digest"
    assert body["deepseek"] == {
        "present": True,
        "key_mask": "sk-…safe",
        "validation_status": "valid",
        "last_validated_at": "2026-08-10T09:30:00Z",
    }
    assert body["schedule_kinds"] == ["daily", "weekdays", "weekly", "cron"]
    assert "Foreign report" not in response.text
    assert "ciphertext" not in response.text
    assert "deepseek-test" not in response.text


async def test_bootstrap_has_safe_empty_credential_status(api_client, user):
    """Inventing credential details when no owned key exists breaks the safe status contract."""
    response = await api_client.get("/api/v1/bootstrap")

    assert response.status_code == 200
    assert response.json()["deepseek"] == {
        "present": False,
        "key_mask": None,
        "validation_status": None,
        "last_validated_at": None,
    }


async def test_source_forms_are_explicit_complete_and_filtered(api_client, settings):
    """Missing, inferred, or unavailable fields would make dynamic source forms unsafe."""
    response = await api_client.get("/api/v1/bootstrap")

    assert response.status_code == 200
    forms = response.json()["source_forms"]
    assert [form["type"] for form in forms] == [item.type for item in SourceCatalog.available(settings)]
    assert {form["type"] for form in forms} >= {"rss", "telegram", "github", "hackernews"}
    capabilities = {item.type: item for item in SourceCatalog.available(settings)}
    for form in forms:
        capability = capabilities[form["type"]]
        assert form["label"] == capability.label
        assert form["stability"] == capability.stability
        assert [field["name"] for field in form["fields"]] == list(capability.schema.model_fields)
        for field in form["fields"]:
            assert field["label"]
            assert field["input_type"] in {"text", "url", "number", "toggle", "select", "string_list"}
            assert isinstance(field["required"], bool)
            assert isinstance(field["advanced"], bool)
            assert set(field) == {
                "name", "label", "input_type", "required", "advanced", "default", "constraints", "options"
            }

    github_type = next(field for form in forms if form["type"] == "github" for field in form["fields"] if field["name"] == "type")
    assert github_type["options"] == [
        {"value": "user_events", "label": "События пользователя"},
        {"value": "repo_releases", "label": "Релизы репозитория"},
    ]
    telegram_limit = next(field for form in forms if form["type"] == "telegram" for field in form["fields"] if field["name"] == "fetch_limit")
    assert telegram_limit["constraints"] == {"min": 1, "max": 100}


async def test_bootstrap_report_summary_includes_last_run(api_client, session: AsyncSession, user, report):
    from src.infoservice.db.models import ReportRun, RunStatus

    session.add_all([
        ReportRun(
            report_id=report.id,
            trigger="manual",
            scheduled_for=datetime(2026, 8, 19, 6, tzinfo=timezone.utc),
            status=RunStatus.FAILED,
            finished_at=datetime(2026, 8, 19, 6, 5, tzinfo=timezone.utc),
        ),
        ReportRun(
            report_id=report.id,
            trigger="scheduled",
            scheduled_for=datetime(2026, 8, 20, 6, tzinfo=timezone.utc),
            status=RunStatus.SUCCEEDED,
            finished_at=datetime(2026, 8, 20, 6, 4, tzinfo=timezone.utc),
            items_seen=20,
            items_selected=5,
        ),
    ])
    await session.commit()

    body = (await api_client.get("/api/v1/bootstrap")).json()

    assert body["reports"][0]["last_run"] == {
        "status": "succeeded",
        "items_selected": 5,
        "finished_at": "2026-08-20T06:04:00Z",
    }


async def test_bootstrap_report_summary_without_runs_has_null_last_run(api_client, report):
    body = (await api_client.get("/api/v1/bootstrap")).json()

    assert body["reports"][0]["last_run"] is None
