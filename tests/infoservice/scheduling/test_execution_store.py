from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from src.infoservice.db.models import FailureNotification, FailureNotificationStatus, ReportRun, RunStatus
from src.infoservice.execution.contracts import ReportExecutionResult
from src.infoservice.execution.service import SqlExecutionStore
from src.infoservice.scheduling.repository import RunRepository


@pytest.mark.asyncio
async def test_failed_result_markdown_is_not_persisted(session_factory, queued_runs) -> None:
    store = SqlExecutionStore(session_factory)
    claim = await store.claim_next("worker-a", datetime.now(timezone.utc))
    assert claim is not None
    context = await store.load(claim)
    result = ReportExecutionResult(
        markdown="unsafe GITHUB_TOKEN=github-value",
        items=[],
        all_items_count=0,
        fetch_report={
            "sources": [
                {"source": "RSS Feeds", "status": "failure", "error": "upstream unavailable"}
            ]
        },
        usage={},
    )

    assert await store.record_success(
        context,
        result,
        "failed",
        safe_failure_summary="RSS Feeds: upstream unavailable",
    ) is True

    async with session_factory() as session:
        run = await session.get(ReportRun, claim.id)
        assert run is not None
        assert run.result_markdown is None


@pytest.mark.asyncio
async def test_failed_result_is_committed_with_one_pending_notification_intent(
    session_factory,
    queued_runs,
) -> None:
    store = SqlExecutionStore(session_factory)
    claim = await store.claim_next("worker-a", datetime.now(timezone.utc))
    assert claim is not None
    context = await store.load(claim)
    result = ReportExecutionResult(
        markdown="unsafe markdown",
        items=[],
        all_items_count=0,
        fetch_report={"sources": [{"source": "RSS Feeds", "status": "failure"}]},
        usage={},
    )

    assert await store.record_success(
        context,
        result,
        "failed",
        safe_failure_summary="RSS Feeds: upstream unavailable",
    ) is True

    async with session_factory() as session:
        run = await session.get(ReportRun, claim.id)
        notification = await session.scalar(
            select(FailureNotification).where(FailureNotification.report_run_id == claim.id)
        )
        assert run is not None
        assert run.status == RunStatus.FAILED
        assert run.error_summary == "RSS Feeds: upstream unavailable"
        assert notification is not None
        assert notification.status == FailureNotificationStatus.PENDING
        assert notification.chat_id == context.chat_id
        assert notification.report_name == context.report.name
        assert notification.scheduled_for == claim.scheduled_for
        assert notification.timezone_name == "UTC"
        assert notification.error_summary == "RSS Feeds: upstream unavailable"


@pytest.mark.asyncio
async def test_exception_failure_is_committed_with_one_pending_notification_intent(
    session_factory,
    queued_runs,
) -> None:
    store = SqlExecutionStore(session_factory)
    claim = await store.claim_next("worker-a", datetime.now(timezone.utc))
    assert claim is not None
    context = await store.load(claim)

    assert await store.record_failure(context, "ValueError: provider unavailable") is True

    async with session_factory() as session:
        run = await session.get(ReportRun, claim.id)
        notifications = (
            await session.scalars(
                select(FailureNotification).where(FailureNotification.report_run_id == claim.id)
            )
        ).all()
        assert run is not None
        assert run.status == RunStatus.FAILED
        assert run.error_summary == "ValueError: provider unavailable"
        assert len(notifications) == 1
        assert notifications[0].status == FailureNotificationStatus.PENDING


@pytest.mark.asyncio
async def test_lost_failure_finalization_creates_no_notification_intent(
    session_factory,
    queued_runs,
) -> None:
    store = SqlExecutionStore(session_factory)
    claim = await store.claim_next("worker-a", datetime.now(timezone.utc))
    assert claim is not None
    context = await store.load(claim)
    async with session_factory.begin() as session:
        run = await session.get(ReportRun, claim.id)
        assert run is not None
        run.status = RunStatus.FAILED
        run.finished_at = datetime.now(timezone.utc)

    assert await store.record_failure(context, "ValueError: former worker") is False

    async with session_factory() as session:
        assert await session.scalar(
            select(FailureNotification).where(FailureNotification.report_run_id == claim.id)
        ) is None


@pytest.mark.asyncio
async def test_stale_attempt_cannot_count_or_finalize_same_worker_reclaim(
    session_factory,
    queued_runs,
) -> None:
    now = datetime.now(timezone.utc)
    store = SqlExecutionStore(session_factory)
    first = await store.claim_next("worker-a", now)
    assert first is not None
    first_context = await store.load(first)
    await store.record_attempt(first_context)
    async with session_factory.begin() as session:
        run = await session.get(ReportRun, first.id)
        assert run is not None
        run.heartbeat_at = now - timedelta(hours=2)

    assert await RunRepository(session_factory).recover_stale(
        now + timedelta(minutes=1),
        timedelta(minutes=30),
    ) == 1
    second = await store.claim_next("worker-a", now + timedelta(minutes=1))
    assert second is not None
    assert second.id == first.id
    assert second.started_at != first.started_at

    await store.record_attempt(first_context)
    assert await store.record_failure(first_context, "ValueError: stale attempt") is False

    async with session_factory() as session:
        run = await session.get(ReportRun, first.id)
        assert run is not None
        assert run.status == RunStatus.RUNNING
        assert run.started_at == second.started_at
        assert run.attempt_count == 1
        assert run.stale_recovery_count == 1
        assert await session.scalar(
            select(FailureNotification).where(FailureNotification.report_run_id == first.id)
        ) is None
