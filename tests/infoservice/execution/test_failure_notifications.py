from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from aiogram.exceptions import TelegramNetworkError
from sqlalchemy import select

from src.infoservice.db.models import (
    FailureNotification,
    FailureNotificationStatus,
    LLMCredential,
    Report,
    ReportRun,
    RunStatus,
    User,
)
from src.infoservice.delivery.telegram import DeliveryResult, TelegramDelivery, TelegramReportRenderer
from src.infoservice.execution.notifications import (
    FailureNotificationService,
    SqlFailureNotificationStore,
)
from src.infoservice.execution.service import ExecutionService, SqlExecutionStore


async def _pending_notification(session_factory) -> FailureNotification:
    scheduled_for = datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc)
    async with session_factory.begin() as session:
        user = User(telegram_user_id=9901, chat_id=9901, timezone="Europe/Moscow")
        report = Report(
            user=user,
            name="Morning",
            schedule_kind="daily",
            schedule_value="09:00",
            timezone="Europe/Moscow",
        )
        run = ReportRun(
            report=report,
            trigger="scheduled",
            scheduled_for=scheduled_for,
            status=RunStatus.FAILED,
            finished_at=scheduled_for,
        )
        notification = FailureNotification(
            report_run=run,
            chat_id=user.chat_id,
            report_name=report.name,
            scheduled_for=scheduled_for,
            timezone_name=report.timezone,
            error_summary="ValueError: provider unavailable",
            available_at=scheduled_for,
        )
        session.add(notification)
        await session.flush()
        notification_id = notification.id
    async with session_factory() as session:
        persisted = await session.get(FailureNotification, notification_id)
        assert persisted is not None
        return persisted


@pytest.mark.asyncio
async def test_terminal_failure_commit_survives_before_any_notification_dispatch(
    session_factory,
) -> None:
    scheduled_for = datetime.now(timezone.utc) - timedelta(minutes=1)
    async with session_factory.begin() as session:
        user = User(telegram_user_id=9902, chat_id=9902, timezone="Europe/Moscow")
        report = Report(
            user=user,
            name="Crash window",
            schedule_kind="daily",
            schedule_value="09:00",
            timezone="Europe/Moscow",
        )
        session.add_all(
            [
                LLMCredential(
                    user=user,
                    provider="deepseek",
                    model="deepseek-reasoner",
                    ciphertext=b"encrypted",
                    key_mask="run…cret",
                ),
                ReportRun(
                    report=report,
                    trigger="scheduled",
                    scheduled_for=scheduled_for,
                ),
            ]
        )
    delivery = SimpleNamespace(send=AsyncMock())
    runtime_secret = "runtime-nonstandard-secret"
    service = ExecutionService(
        store=SqlExecutionStore(session_factory),
        executor=SimpleNamespace(
            execute=AsyncMock(
                side_effect=ValueError(
                    '{"access_token":"plain token", "password":"hunter two"} '
                    + runtime_secret
                )
            )
        ),
        delivery=delivery,
        renderer=TelegramReportRenderer(),
        cipher=SimpleNamespace(decrypt=lambda _: runtime_secret),
        worker_id="worker-a",
        sleep=AsyncMock(),
    )

    assert await service.run_once() is True

    delivery.send.assert_not_awaited()
    async with session_factory() as session:
        run = await session.scalar(select(ReportRun))
        notification = await session.scalar(select(FailureNotification))
        assert run is not None
        assert notification is not None
        assert run.status == RunStatus.FAILED
        assert notification.report_run_id == run.id
        assert notification.status == FailureNotificationStatus.PENDING
        for forbidden in ("plain token", "hunter two", runtime_secret):
            assert forbidden not in (run.error_summary or "")
            assert forbidden not in notification.error_summary


@pytest.mark.asyncio
async def test_concurrent_notification_claimers_claim_one_intent(session_factory) -> None:
    notification = await _pending_notification(session_factory)
    now = datetime(2026, 8, 12, 15, tzinfo=timezone.utc)
    store = SqlFailureNotificationStore(session_factory, lease_timeout=timedelta(minutes=5))

    first, second = await asyncio.gather(
        store.claim_next("notifier-a", now),
        store.claim_next("notifier-b", now),
    )

    claims = [claim for claim in (first, second) if claim is not None]
    assert len(claims) == 1
    assert claims[0].id == notification.id


@pytest.mark.asyncio
async def test_expired_claim_is_reclaimed_with_same_identity_until_durably_sent(
    session_factory,
) -> None:
    notification = await _pending_notification(session_factory)
    now = datetime(2026, 8, 12, 15, tzinfo=timezone.utc)
    store = SqlFailureNotificationStore(session_factory, lease_timeout=timedelta(minutes=5))

    first = await store.claim_next("notifier-a", now)
    assert first is not None
    assert await store.claim_next("notifier-b", now + timedelta(minutes=4)) is None

    reclaimed = await store.claim_next("notifier-b", now + timedelta(minutes=6))
    assert reclaimed is not None
    assert reclaimed.id == first.id == notification.id
    assert reclaimed.attempt_count == 2
    assert await store.mark_sent(first, now + timedelta(minutes=6)) is False
    assert await store.release_for_retry(
        first,
        now + timedelta(minutes=6),
        delay=timedelta(seconds=1),
    ) is False
    assert await store.mark_sent(reclaimed, now + timedelta(minutes=6)) is True
    assert await store.claim_next("notifier-c", now + timedelta(days=1)) is None

    async with session_factory() as session:
        persisted = await session.get(FailureNotification, notification.id)
        assert persisted is not None
        assert persisted.status == FailureNotificationStatus.SENT
        assert persisted.sent_at == now + timedelta(minutes=6)


@pytest.mark.asyncio
async def test_failed_delivery_releases_same_intent_for_later_retry(session_factory) -> None:
    notification = await _pending_notification(session_factory)
    now = datetime(2026, 8, 12, 15, tzinfo=timezone.utc)
    store = SqlFailureNotificationStore(session_factory, lease_timeout=timedelta(minutes=5))
    claim = await store.claim_next("notifier-a", now)
    assert claim is not None

    assert await store.release_for_retry(claim, now, delay=timedelta(seconds=30)) is True
    assert await store.claim_next("notifier-b", now + timedelta(seconds=29)) is None
    retry = await store.claim_next("notifier-b", now + timedelta(seconds=30))

    assert retry is not None
    assert retry.id == notification.id
    assert retry.attempt_count == 2


@pytest.mark.asyncio
async def test_notification_service_marks_only_accepted_delivery_sent() -> None:
    claim = SimpleNamespace(
        id="notification-id",
        report_run_id="run-id",
        chat_id=123,
        report_name="Morning",
        scheduled_for=datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc),
        timezone_name="Europe/Moscow",
        error_summary="ValueError: provider unavailable",
        worker_id="notifier-a",
        claimed_at=datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
        attempt_count=1,
    )
    store = SimpleNamespace(
        claim_next=AsyncMock(return_value=claim),
        mark_sent=AsyncMock(return_value=True),
        release_for_retry=AsyncMock(),
    )
    delivery = SimpleNamespace(send=AsyncMock(return_value=DeliveryResult("sent")))
    service = FailureNotificationService(
        store=store,
        delivery=delivery,
        renderer=TelegramReportRenderer(),
        worker_id="notifier-a",
        now=lambda: datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )

    assert await service.run_once() is True

    rendered = delivery.send.await_args.args[1]
    assert "Morning" in rendered.messages[0]
    assert "12.08.2026 17:01" in rendered.messages[0]
    store.mark_sent.assert_awaited_once_with(
        claim,
        datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )
    store.release_for_retry.assert_not_awaited()


@pytest.mark.asyncio
async def test_notification_service_retries_without_retrying_report_execution() -> None:
    claim = SimpleNamespace(
        id="notification-id",
        report_run_id="run-id",
        chat_id=123,
        report_name="Morning",
        scheduled_for=datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc),
        timezone_name="UTC",
        error_summary="ValueError: provider unavailable",
        worker_id="notifier-a",
        claimed_at=datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
        attempt_count=1,
    )
    store = SimpleNamespace(
        claim_next=AsyncMock(return_value=claim),
        mark_sent=AsyncMock(),
        release_for_retry=AsyncMock(return_value=True),
    )
    service = FailureNotificationService(
        store=store,
        delivery=SimpleNamespace(send=AsyncMock(return_value=DeliveryResult("failed"))),
        renderer=TelegramReportRenderer(),
        worker_id="notifier-a",
        now=lambda: datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )

    assert await service.run_once() is True

    store.mark_sent.assert_not_awaited()
    store.release_for_retry.assert_awaited_once_with(
        claim,
        datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
        delay=timedelta(seconds=1),
    )


@pytest.mark.asyncio
async def test_ambiguous_telegram_response_uses_at_least_once_delivery_with_stable_identity() -> None:
    claim = SimpleNamespace(
        id="stable-notification-id",
        report_run_id="run-id",
        chat_id=123,
        report_name="Morning",
        scheduled_for=datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc),
        timezone_name="UTC",
        error_summary="ValueError: provider unavailable",
        worker_id="notifier-a",
        claimed_at=datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
        attempt_count=1,
    )
    store = SimpleNamespace(
        claim_next=AsyncMock(return_value=claim),
        mark_sent=AsyncMock(return_value=True),
        release_for_retry=AsyncMock(),
    )
    bot = SimpleNamespace(
        send_message=AsyncMock(
            side_effect=[
                TelegramNetworkError(method=None, message="response lost"),
                object(),
            ]
        )
    )
    service = FailureNotificationService(
        store=store,
        delivery=TelegramDelivery(bot, sleep=AsyncMock()),
        renderer=TelegramReportRenderer(),
        worker_id="notifier-a",
        now=lambda: datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )

    assert await service.run_once() is True

    assert bot.send_message.await_count == 2
    assert bot.send_message.await_args_list[0].kwargs == bot.send_message.await_args_list[1].kwargs
    store.mark_sent.assert_awaited_once_with(
        claim,
        datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )
    store.release_for_retry.assert_not_awaited()


@pytest.mark.asyncio
async def test_renderer_exception_leaves_notification_recoverable() -> None:
    claim = SimpleNamespace(
        id="stable-notification-id",
        report_run_id="run-id",
        chat_id=123,
        report_name="Morning",
        scheduled_for=datetime(2026, 8, 12, 14, 1, tzinfo=timezone.utc),
        timezone_name="UTC",
        error_summary="ValueError: provider unavailable",
        worker_id="notifier-a",
        claimed_at=datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
        attempt_count=1,
    )
    store = SimpleNamespace(
        claim_next=AsyncMock(return_value=claim),
        mark_sent=AsyncMock(),
        release_for_retry=AsyncMock(return_value=True),
    )

    def render_failure(*_args):
        raise ValueError("bad timezone")

    service = FailureNotificationService(
        store=store,
        delivery=SimpleNamespace(send=AsyncMock()),
        renderer=SimpleNamespace(render_failure=render_failure),
        worker_id="notifier-a",
        now=lambda: datetime(2026, 8, 12, 15, tzinfo=timezone.utc),
    )

    assert await service.run_once() is True

    store.mark_sent.assert_not_awaited()
    store.release_for_retry.assert_awaited_once()


@pytest.mark.asyncio
async def test_claim_failure_does_not_terminate_notification_service() -> None:
    delivery = SimpleNamespace(send=AsyncMock())
    service = FailureNotificationService(
        store=SimpleNamespace(claim_next=AsyncMock(side_effect=OSError("database unavailable"))),
        delivery=delivery,
        renderer=TelegramReportRenderer(),
        worker_id="notifier-a",
    )

    assert await service.run_once() is False

    delivery.send.assert_not_awaited()
