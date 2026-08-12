"""Durable at-least-once delivery for failed-run Telegram notifications."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Protocol
from uuid import UUID, uuid4

from sqlalchemy import and_, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.infoservice.db.models import FailureNotification, FailureNotificationStatus
from src.infoservice.security.credentials import redact_secret_text

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ClaimedFailureNotification:
    """Immutable delivery snapshot fenced by a unique claim token."""

    id: UUID
    report_run_id: UUID | None
    chat_id: int
    report_name: str
    scheduled_for: datetime
    timezone_name: str
    error_summary: str
    worker_id: str
    claim_token: UUID
    claimed_at: datetime
    attempt_count: int


class FailureNotificationStore(Protocol):
    async def claim_next(
        self,
        worker_id: str,
        now: datetime,
    ) -> ClaimedFailureNotification | None: ...

    async def mark_sent(
        self,
        claim: ClaimedFailureNotification,
        now: datetime,
    ) -> bool: ...

    async def release_for_retry(
        self,
        claim: ClaimedFailureNotification,
        now: datetime,
        *,
        delay: timedelta,
    ) -> bool: ...


def add_failure_notification_intent(
    session: AsyncSession,
    *,
    report_run_id: UUID,
    chat_id: int,
    report_name: str,
    scheduled_for: datetime,
    timezone_name: str,
    error_summary: str,
) -> FailureNotification:
    """Stage one immutable outbox row in the caller's failure transaction."""
    notification = FailureNotification(
        report_run_id=report_run_id,
        chat_id=chat_id,
        report_name=report_name,
        scheduled_for=_as_utc(scheduled_for),
        timezone_name=timezone_name or "UTC",
        error_summary=redact_secret_text(error_summary)[:1000],
    )
    session.add(notification)
    return notification


class SqlFailureNotificationStore:
    """Claim and settle outbox rows in short PostgreSQL transactions."""

    def __init__(
        self,
        session_factory: Any,
        *,
        lease_timeout: timedelta = timedelta(minutes=5),
    ) -> None:
        if lease_timeout <= timedelta(0):
            raise ValueError("notification lease_timeout must be positive")
        self._factory = session_factory
        self._lease_timeout = lease_timeout

    async def claim_next(
        self,
        worker_id: str,
        now: datetime,
    ) -> ClaimedFailureNotification | None:
        now = _as_utc(now)
        expired_before = now - self._lease_timeout
        async with self._factory.begin() as session:
            statement = (
                select(FailureNotification)
                .where(
                    or_(
                        and_(
                            FailureNotification.status == FailureNotificationStatus.PENDING,
                            FailureNotification.available_at <= now,
                        ),
                        and_(
                            FailureNotification.status == FailureNotificationStatus.SENDING,
                            FailureNotification.claimed_at <= expired_before,
                        ),
                    )
                )
                .order_by(
                    FailureNotification.available_at,
                    FailureNotification.created_at,
                    FailureNotification.id,
                )
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            notification = (await session.scalars(statement)).one_or_none()
            if notification is None:
                return None
            notification.status = FailureNotificationStatus.SENDING
            notification.worker_id = worker_id
            notification.claim_token = uuid4()
            notification.claimed_at = now
            notification.attempt_count += 1
            await session.flush()
            return ClaimedFailureNotification(
                id=notification.id,
                report_run_id=notification.report_run_id,
                chat_id=notification.chat_id,
                report_name=notification.report_name,
                scheduled_for=notification.scheduled_for,
                timezone_name=notification.timezone_name,
                error_summary=notification.error_summary,
                worker_id=worker_id,
                claim_token=notification.claim_token,
                claimed_at=now,
                attempt_count=notification.attempt_count,
            )

    async def mark_sent(
        self,
        claim: ClaimedFailureNotification,
        now: datetime,
    ) -> bool:
        now = _as_utc(now)
        async with self._factory.begin() as session:
            result = await session.execute(
                update(FailureNotification)
                .where(*_claim_fence(claim))
                .values(
                    status=FailureNotificationStatus.SENT,
                    sent_at=now,
                    worker_id=None,
                    claim_token=None,
                    claimed_at=None,
                )
            )
            return result.rowcount == 1

    async def release_for_retry(
        self,
        claim: ClaimedFailureNotification,
        now: datetime,
        *,
        delay: timedelta,
    ) -> bool:
        now = _as_utc(now)
        if delay < timedelta(0):
            raise ValueError("notification retry delay cannot be negative")
        async with self._factory.begin() as session:
            result = await session.execute(
                update(FailureNotification)
                .where(*_claim_fence(claim))
                .values(
                    status=FailureNotificationStatus.PENDING,
                    available_at=now + delay,
                    worker_id=None,
                    claim_token=None,
                    claimed_at=None,
                )
            )
            return result.rowcount == 1


class FailureNotificationService:
    """Deliver one durable intent with at-least-once external semantics.

    Telegram has no idempotency key. If it accepts a message and the process
    loses the response or dies before ``mark_sent``, the same stable outbox id
    is reclaimed and may be delivered again. A durable ``sent`` row prevents
    further claims once acknowledgement is recorded.
    """

    def __init__(
        self,
        *,
        store: FailureNotificationStore,
        delivery: Any,
        renderer: Any,
        worker_id: str,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        self.store = store
        self.delivery = delivery
        self.renderer = renderer
        self.worker_id = worker_id
        self._now = now or (lambda: datetime.now(timezone.utc))

    async def run_once(self) -> bool:
        try:
            claim = await self.store.claim_next(self.worker_id, self._now())
        except Exception:
            logger.warning("report_failure_notification_claim_failed")
            return False
        if claim is None:
            return False

        delivery_status = "failed"
        try:
            rendered = self.renderer.render_failure(
                claim.report_name,
                claim.scheduled_for,
                claim.timezone_name,
                claim.error_summary,
            )
            result = await self.delivery.send(claim.chat_id, rendered)
            delivery_status = getattr(result, "status", "failed")
        except Exception:
            logger.warning(
                "report_failure_notification_delivery_failed",
                extra={
                    "notification_id": str(claim.id),
                    "run_id": str(claim.report_run_id),
                },
            )

        settled_at = self._now()
        if delivery_status == "sent":
            try:
                marked = await self.store.mark_sent(claim, settled_at)
            except Exception:
                marked = False
            if not marked:
                logger.warning(
                    "report_failure_notification_sent_state_unconfirmed",
                    extra={
                        "notification_id": str(claim.id),
                        "run_id": str(claim.report_run_id),
                    },
                )
            return True

        try:
            released = await self.store.release_for_retry(
                claim,
                settled_at,
                delay=_retry_delay(claim.attempt_count, delivery_status),
            )
        except Exception:
            released = False
        if not released:
            logger.warning(
                "report_failure_notification_retry_state_unconfirmed",
                extra={
                    "notification_id": str(claim.id),
                    "run_id": str(claim.report_run_id),
                },
            )
        else:
            logger.warning(
                "report_failure_notification_deferred",
                extra={
                    "notification_id": str(claim.id),
                    "run_id": str(claim.report_run_id),
                    "delivery_status": delivery_status,
                    "attempt_count": claim.attempt_count,
                },
            )
        return True


def _claim_fence(claim: ClaimedFailureNotification) -> tuple[Any, ...]:
    return (
        FailureNotification.id == claim.id,
        FailureNotification.status == FailureNotificationStatus.SENDING,
        FailureNotification.worker_id == claim.worker_id,
        FailureNotification.claim_token == claim.claim_token,
    )


def _retry_delay(attempt_count: int, delivery_status: str) -> timedelta:
    if delivery_status == "forbidden":
        return timedelta(hours=1)
    seconds = min(2 ** max(0, attempt_count - 1), 3600)
    return timedelta(seconds=seconds)


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        raise ValueError("notification timestamps must be timezone-aware")
    return value.astimezone(timezone.utc)
