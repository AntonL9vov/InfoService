from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select

from src.infoservice.db.models import FailureNotification, FailureNotificationStatus, Report, ReportRun, RunStatus, User
from src.infoservice.scheduling.service import SchedulerService, delete_expired_runs


@pytest.mark.asyncio
async def test_scheduler_enqueues_recovers_and_runs_retention_once_per_day():
    repository = SimpleNamespace(enqueue_due=AsyncMock(return_value=[]), recover_stale=AsyncMock(return_value=0))
    retention = AsyncMock()
    service = SchedulerService(repository=repository, retention=retention, stale_timeout=timedelta(minutes=30))

    await service.tick()

    repository.enqueue_due.assert_awaited_once()
    repository.recover_stale.assert_awaited_once()
    retention.assert_awaited_once()


@pytest.mark.asyncio
async def test_scheduler_stops_after_current_tick():
    stop_event = asyncio.Event()
    repository = SimpleNamespace(enqueue_due=AsyncMock(side_effect=lambda *_: stop_event.set()), recover_stale=AsyncMock())
    service = SchedulerService(repository=repository, retention=AsyncMock(), stale_timeout=timedelta(minutes=30), poll_seconds=0)

    await service.run(stop_event)

    assert repository.enqueue_due.await_count == 1


@pytest.mark.asyncio
async def test_retention_preserves_runs_with_unsent_failure_notifications(session_factory) -> None:
    cutoff = datetime(2026, 8, 1, tzinfo=timezone.utc)
    finished_at = cutoff - timedelta(days=1)
    async with session_factory.begin() as session:
        user = User(telegram_user_id=8810, chat_id=8810, timezone="UTC")
        report = Report(
            user=user,
            name="Retention",
            schedule_kind="daily",
            schedule_value="09:00",
            timezone="UTC",
        )
        pending_run = ReportRun(
            report=report,
            trigger="scheduled",
            scheduled_for=finished_at,
            status=RunStatus.FAILED,
            finished_at=finished_at,
        )
        sent_run = ReportRun(
            report=report,
            trigger="manual",
            scheduled_for=finished_at + timedelta(minutes=1),
            status=RunStatus.FAILED,
            finished_at=finished_at,
        )
        pending = FailureNotification(
            report_run=pending_run,
            chat_id=user.chat_id,
            report_name=report.name,
            scheduled_for=pending_run.scheduled_for,
            timezone_name="UTC",
            error_summary="pending failure",
            available_at=finished_at,
        )
        sent = FailureNotification(
            report_run=sent_run,
            chat_id=user.chat_id,
            report_name=report.name,
            scheduled_for=sent_run.scheduled_for,
            timezone_name="UTC",
            error_summary="sent failure",
            status=FailureNotificationStatus.SENT,
            available_at=finished_at,
            sent_at=finished_at,
        )
        orphaned_sent = FailureNotification(
            report_run_id=None,
            chat_id=user.chat_id,
            report_name="Deleted report",
            scheduled_for=finished_at,
            timezone_name="UTC",
            error_summary="already delivered",
            status=FailureNotificationStatus.SENT,
            available_at=finished_at,
            sent_at=finished_at,
        )
        session.add_all([pending, sent, orphaned_sent])
        await session.flush()
        pending_run_id = pending_run.id
        sent_run_id = sent_run.id

    await delete_expired_runs(session_factory, cutoff)

    async with session_factory() as session:
        assert await session.get(ReportRun, pending_run_id) is not None
        assert await session.get(ReportRun, sent_run_id) is None
        notifications = (await session.scalars(select(FailureNotification))).all()
        assert [item.report_run_id for item in notifications] == [pending_run_id]
