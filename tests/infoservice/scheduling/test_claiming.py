import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from src.infoservice.db.models import FailureNotification, Report, ReportRun, RunStatus, User
from src.infoservice.db.repositories.manual_runs import ManualRunRepository, ManualRunResult
from src.infoservice.scheduling.repository import RunRepository, SchedulerRepository



def utcnow() -> datetime:
    return datetime.now(timezone.utc)


@pytest.mark.asyncio
async def test_enqueue_due_is_idempotent_and_advances_schedule(session_factory, due_report):
    report, due_at = due_report
    repository = SchedulerRepository(session_factory)

    first = await repository.enqueue_due(utcnow(), limit=10)
    second = await repository.enqueue_due(utcnow(), limit=10)

    assert len(first) == 1
    assert second == []
    async with session_factory() as session:
        run = await session.get(ReportRun, first[0])
        refreshed_report = await session.get(Report, report.id)
    assert run.scheduled_for == due_at
    assert refreshed_report.next_run_at > utcnow()


@pytest.mark.asyncio
async def test_two_claimers_do_not_claim_runs_for_the_same_user(session_factory, queued_runs):
    run_repo = RunRepository(session_factory)

    first, second = await asyncio.gather(
        run_repo.claim_next("worker-a", utcnow()),
        run_repo.claim_next("worker-b", utcnow()),
    )

    assert sum(claim is not None for claim in (first, second)) == 1


@pytest.mark.asyncio
async def test_concurrent_manual_enqueues_create_one_run_and_apply_cooldown(session_factory, due_report):
    report, _ = due_report
    now = utcnow()

    async def enqueue():
        async with session_factory.begin() as session:
            return await ManualRunRepository(session).enqueue(report.user_id, report.id, now)

    first, second = await asyncio.gather(enqueue(), enqueue())

    assert sorted((first, second), key=lambda result: result.value) == [ManualRunResult.COOLDOWN, ManualRunResult.ENQUEUED]
    async with session_factory() as session:
        runs = (await session.scalars(select(ReportRun).where(ReportRun.report_id == report.id))).all()
    assert len(runs) == 1
    assert runs[0].trigger.value == "manual"


@pytest.mark.asyncio
async def test_two_claimers_can_claim_runs_for_different_users(session_factory):
    now = utcnow()
    async with session_factory.begin() as session:
        reports = [
            Report(
                user=User(telegram_user_id=9000 + index, chat_id=9000 + index, timezone="UTC"),
                name=f"Report {index}", schedule_kind="daily", schedule_value="09:00",
            )
            for index in range(2)
        ]
        for report in reports:
            session.add(ReportRun(report=report, trigger="scheduled", scheduled_for=now))

    run_repo = RunRepository(session_factory)
    first, second = await asyncio.gather(
        run_repo.claim_next("worker-a", now),
        run_repo.claim_next("worker-b", now),
    )

    assert first is not None
    assert second is not None
    assert first.id != second.id


@pytest.mark.asyncio
async def test_recover_stale_requeues_once_then_fails_safely(session_factory, queued_runs):
    now = utcnow()
    async with session_factory.begin() as session:
        run = (await session.scalars(select(ReportRun).limit(1))).one()
        run_id = run.id
        run.status = RunStatus.RUNNING
        run.started_at = now - timedelta(hours=2)

    repository = RunRepository(session_factory)
    assert await repository.recover_stale(now, timedelta(minutes=30)) == 1
    async with session_factory() as session:
        run = await session.get(ReportRun, run_id)
        assert run is not None
        assert run.status == RunStatus.QUEUED
        assert run.attempt_count == 0
        assert run.stale_recovery_count == 1
        assert await session.scalar(
            select(FailureNotification).where(FailureNotification.report_run_id == run_id)
        ) is None
        run.status = RunStatus.RUNNING
        run.started_at = now - timedelta(hours=2)
        run.stale_recovery_count = 1
        await session.commit()

    assert await repository.recover_stale(now, timedelta(minutes=30)) == 1
    async with session_factory() as session:
        run = await session.get(ReportRun, run_id)
        assert run is not None
        notification = await session.scalar(
            select(FailureNotification).where(FailureNotification.report_run_id == run_id)
        )
    assert run.status == RunStatus.FAILED
    assert run.attempt_count == 0
    assert run.stale_recovery_count == 2
    assert notification is not None
    assert notification.chat_id == 8802
    assert notification.report_name == "Claim report"
    assert notification.scheduled_for == run.scheduled_for
    assert notification.error_summary == "Run abandoned after stale worker recovery"


@pytest.mark.asyncio
async def test_recover_stale_keeps_long_running_run_with_recent_heartbeat(session_factory, queued_runs):
    now = utcnow()
    async with session_factory.begin() as session:
        run = (await session.scalars(select(ReportRun).limit(1))).one()
        run_id = run.id
        run.status = RunStatus.RUNNING
        run.worker_id = "worker-still-running"
        run.started_at = now - timedelta(hours=2)
        run.heartbeat_at = now - timedelta(minutes=1)

    repository = RunRepository(session_factory)

    assert await repository.recover_stale(now, timedelta(minutes=30)) == 0
    async with session_factory() as session:
        run = await session.get(ReportRun, run_id)
        assert run is not None
        assert run.status == RunStatus.RUNNING
        assert run.worker_id == "worker-still-running"


@pytest.mark.asyncio
async def test_stale_claim_cannot_heartbeat_same_worker_reclaim(session_factory, queued_runs):
    repository = RunRepository(session_factory)
    first_started = utcnow()
    first = await repository.claim_next("worker-a", first_started)
    assert first is not None
    async with session_factory.begin() as session:
        run = await session.get(ReportRun, first.id)
        assert run is not None
        run.started_at = first_started - timedelta(hours=2)
        run.heartbeat_at = first_started - timedelta(hours=2)

    recovery_time = first_started + timedelta(minutes=1)
    assert await repository.recover_stale(recovery_time, timedelta(minutes=30)) == 1
    second = await repository.claim_next("worker-a", recovery_time)
    assert second is not None
    assert second.id == first.id
    assert second.started_at != first.started_at

    assert await repository.touch_claim(first, recovery_time + timedelta(minutes=1)) is False
    assert await repository.touch_claim(second, recovery_time + timedelta(minutes=1)) is True
