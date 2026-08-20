from __future__ import annotations

from datetime import datetime, timezone
from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import (
    FailureNotification,
    FailureNotificationStatus,
    Report,
    ReportRun,
)


pytestmark = pytest.mark.asyncio


def valid_report_payload(*, name: str = "AI daily") -> dict[str, object]:
    return {
        "name": name,
        "enabled": True,
        "language": "ru",
        "lookback_hours": 24,
        "ai_score_threshold": 7,
        "max_items": 10,
        "min_items": 3,
        "categories": ["AI"],
        "exclusions": [],
        "custom_instruction": "Prefer primary sources",
        "schedule_kind": "daily",
        "schedule_value": "09:00",
        "timezone": "Europe/Moscow",
    }


async def test_create_and_get_report_returns_server_authoritative_settings(api_client):
    """Skipping explicit request/domain mapping would lose settings or expose ORM fields."""
    response = await api_client.post("/api/v1/reports", json=valid_report_payload())

    assert response.status_code == 201
    body = response.json()
    assert body == {
        "id": body["id"],
        **valid_report_payload(),
        "ai_score_threshold": 7.0,
        "next_run_at": body["next_run_at"],
    }
    assert datetime.fromisoformat(body["next_run_at"]).tzinfo is not None

    fetched = await api_client.get(f"/api/v1/reports/{body['id']}")
    assert fetched.status_code == 200
    assert fetched.json() == body


async def test_disabled_report_has_no_next_run(api_client):
    """Calculating a due time for a paused report would let the scheduler execute it."""
    payload = valid_report_payload(name="Paused")
    payload["enabled"] = False

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 201
    assert response.json()["next_run_at"] is None


async def test_patch_merges_schedule_and_distinguishes_omitted_instruction_from_null(api_client):
    """Replacing omitted fields or skipping explicit null would corrupt partial edits."""
    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    path = f"/api/v1/reports/{created.json()['id']}"

    changed_schedule = await api_client.patch(path, json={"schedule_value": "10:30"})

    assert changed_schedule.status_code == 200
    changed = changed_schedule.json()
    assert changed["schedule_kind"] == "daily"
    assert changed["schedule_value"] == "10:30"
    assert changed["timezone"] == "Europe/Moscow"
    assert changed["custom_instruction"] == "Prefer primary sources"
    assert changed["next_run_at"] is not None

    cleared = await api_client.patch(path, json={"custom_instruction": None})

    assert cleared.status_code == 200
    assert cleared.json()["custom_instruction"] is None
    assert cleared.json()["schedule_value"] == "10:30"


async def test_pause_clears_next_run_and_resume_recomputes_it(api_client):
    """Leaving a paused report due, or a resumed report unscheduled, breaks enable semantics."""
    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    path = f"/api/v1/reports/{created.json()['id']}"

    paused = await api_client.patch(path, json={"enabled": False})
    resumed = await api_client.patch(path, json={"enabled": True})

    assert paused.status_code == 200
    assert paused.json()["next_run_at"] is None
    assert resumed.status_code == 200
    assert resumed.json()["next_run_at"] is not None


async def test_delete_report_returns_204_then_owned_get_is_404(api_client):
    """Failing to delete or leaking a tombstoned report breaks CRUD semantics."""
    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    path = f"/api/v1/reports/{created.json()['id']}"

    deleted = await api_client.delete(path)
    fetched = await api_client.get(path)

    assert deleted.status_code == 204
    assert deleted.content == b""
    assert fetched.status_code == 404


async def test_delete_report_preserves_committed_unsent_failure_notification(
    api_client,
    session: AsyncSession,
    report: Report,
):
    scheduled_for = datetime.now(timezone.utc)
    run = ReportRun(
        report=report,
        trigger="manual",
        scheduled_for=scheduled_for,
        status="failed",
        finished_at=scheduled_for,
    )
    notification = FailureNotification(
        report_run=run,
        chat_id=1001,
        report_name=report.name,
        scheduled_for=scheduled_for,
        timezone_name="Europe/Moscow",
        error_summary="provider unavailable",
        status=FailureNotificationStatus.PENDING,
        available_at=scheduled_for,
    )
    session.add(notification)
    await session.commit()
    notification_id = notification.id

    response = await api_client.delete(f"/api/v1/reports/{report.id}")

    assert response.status_code == 204
    session.expire_all()
    preserved = await session.get(FailureNotification, notification_id)
    assert preserved is not None
    assert preserved.report_run_id is None
    assert preserved.status == FailureNotificationStatus.PENDING


async def test_second_user_get_patch_delete_returns_same_404(second_user_client, report):
    """A distinguishable foreign-resource response would leak ownership and permit mutation."""
    path = f"/api/v1/reports/{report.id}"

    get_response = await second_user_client.get(path)
    patch_response = await second_user_client.patch(path, json={"name": "stolen"})
    delete_response = await second_user_client.delete(path)

    assert [get_response.status_code, patch_response.status_code, delete_response.status_code] == [404, 404, 404]
    assert get_response.json() == patch_response.json() == delete_response.json()


async def test_absent_and_foreign_reports_are_indistinguishable(second_user_client, report):
    """Different missing and foreign bodies would reveal whether another owner has the UUID."""
    foreign = await second_user_client.get(f"/api/v1/reports/{report.id}")
    absent = await second_user_client.get(f"/api/v1/reports/{uuid4()}")

    assert foreign.status_code == absent.status_code == 404
    assert foreign.json() == absent.json()


async def test_sixth_report_returns_409(api_client):
    """Bypassing the repository limit through the API would exceed the product cap."""
    for index in range(5):
        response = await api_client.post(
            "/api/v1/reports", json=valid_report_payload(name=f"Report {index}")
        )
        assert response.status_code == 201

    response = await api_client.post(
        "/api/v1/reports", json=valid_report_payload(name="Report 6")
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "limit_exceeded"


async def test_invalid_cron_returns_field_error(api_client):
    """Accepting a too-frequent cron, or returning a root error, defeats safe inline editing."""
    payload = valid_report_payload(name="Bad cron")
    payload.update(schedule_kind="cron", schedule_value="* * * * *")

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"schedule_value": "Некорректное значение"}


async def test_invalid_schedule_patch_is_atomic(api_client, session: AsyncSession):
    """Flushing rule edits before schedule validation would leave a partially applied PATCH."""
    created = await api_client.post("/api/v1/reports", json=valid_report_payload())
    path = f"/api/v1/reports/{created.json()['id']}"

    response = await api_client.patch(
        path,
        json={"name": "Must not persist", "timezone": "Secret/Unknown"},
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"timezone": "Некорректное значение"}
    session.expire_all()
    fetched = await api_client.get(path)
    assert fetched.json()["name"] == "AI daily"
    assert fetched.json()["timezone"] == "Europe/Moscow"


@pytest.mark.parametrize("timezone_name", ["/etc/passwd", "../UTC"])
async def test_path_like_timezone_on_create_returns_safe_field_error(api_client, timezone_name):
    """Letting ZoneInfo's path-key ValueError escape would turn malformed input into a 500."""
    payload = valid_report_payload(name="Bad timezone")
    payload["timezone"] = timezone_name

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"timezone": "Некорректное значение"}
    assert timezone_name not in response.text


@pytest.mark.parametrize("timezone_name", ["/etc/passwd", "../UTC"])
async def test_path_like_timezone_patch_is_atomic_and_redacted(api_client, report, timezone_name):
    """A malformed timezone must neither leak its value nor persist sibling PATCH fields."""
    path = f"/api/v1/reports/{report.id}"

    response = await api_client.patch(
        path,
        json={"name": "Must not persist", "timezone": timezone_name},
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {"timezone": "Некорректное значение"}
    assert timezone_name not in response.text
    fetched = await api_client.get(path)
    assert fetched.json()["name"] == "AI digest"


@pytest.mark.parametrize(
    "field",
    [
        "name",
        "enabled",
        "language",
        "lookback_hours",
        "ai_score_threshold",
        "max_items",
        "categories",
        "exclusions",
        "schedule_kind",
        "schedule_value",
        "timezone",
    ],
)
async def test_patch_rejects_null_for_non_nullable_fields(api_client, report, field):
    """Treating explicit null as omission would silently accept an invalid PATCH contract."""
    response = await api_client.patch(
        f"/api/v1/reports/{report.id}",
        json={field: None},
    )

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {field: "Некорректное значение"}


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("name", ""),
        ("name", "x" * 256),
        ("language", "de"),
        ("lookback_hours", 0),
        ("ai_score_threshold", 11),
        ("max_items", 31),
        ("custom_instruction", "x" * 2001),
    ],
)
async def test_report_field_limits_return_keyed_422(api_client, field, value):
    """Letting model-limit violations reach PostgreSQL would produce unsafe server errors."""
    payload = valid_report_payload()
    payload[field] = value

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 422
    assert response.json()["error"]["fields"] == {field: "Некорректное значение"}


@pytest.mark.parametrize("field", ["categories", "exclusions"])
@pytest.mark.parametrize(
    "value",
    [
        [f"topic-{index}" for index in range(51)],
        ["x" * 256],
        ["   "],
    ],
)
async def test_report_string_lists_have_count_and_item_limits(
    api_client,
    field,
    value,
):
    payload = valid_report_payload()
    payload[field] = value

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 422
    assert next(iter(response.json()["error"]["fields"])).startswith(field)


async def test_report_patch_uses_the_same_string_list_limits(api_client, report):
    response = await api_client.patch(
        f"/api/v1/reports/{report.id}",
        json={"categories": [f"topic-{index}" for index in range(51)]},
    )

    assert response.status_code == 422
    assert next(iter(response.json()["error"]["fields"])).startswith("categories")


async def test_create_rejects_min_items_above_max_items(api_client):
    payload = valid_report_payload(name="Greedy")
    payload["min_items"] = 12
    payload["max_items"] = 10

    response = await api_client.post("/api/v1/reports", json=payload)

    assert response.status_code == 422


async def test_update_validates_min_items_against_effective_max(api_client):
    created = await api_client.post("/api/v1/reports", json=valid_report_payload(name="Bounded"))
    report_id = created.json()["id"]

    rejected = await api_client.patch(f"/api/v1/reports/{report_id}", json={"min_items": 20})
    assert rejected.status_code == 422

    accepted = await api_client.patch(f"/api/v1/reports/{report_id}", json={"min_items": 5})
    assert accepted.status_code == 200
    assert accepted.json()["min_items"] == 5
