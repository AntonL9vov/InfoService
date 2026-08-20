from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Request
from sqlalchemy import func, select

from src.infoservice.db.models import LLMCredential, ReportRun, RunStatus, Source
from src.infoservice.db.repositories.reports import ReportRepository
from src.infoservice.web.dependencies import AuthenticatedDependency
from src.infoservice.web.schemas import BootstrapResponse, DeepSeekCredentialStatus, ReportLastRun, ReportSummary, UserSummary
from src.infoservice.web.source_forms import available_source_forms


router = APIRouter()


@router.get("/bootstrap", response_model=BootstrapResponse)
async def bootstrap(
    request: Request,
    context: AuthenticatedDependency,
) -> BootstrapResponse:
    reports = await ReportRepository(context.session).list_owned(context.user.id)
    source_counts: dict[UUID, int] = {}
    if reports:
        counts = await context.session.execute(
            select(Source.report_id, func.count(Source.id))
            .where(Source.report_id.in_([report.id for report in reports]))
            .group_by(Source.report_id)
        )
        source_counts = dict(counts.all())

    last_runs: dict[UUID, ReportLastRun] = {}
    if reports:
        ranked = (
            select(
                ReportRun.report_id,
                ReportRun.status,
                ReportRun.items_selected,
                ReportRun.finished_at,
                func.row_number()
                .over(partition_by=ReportRun.report_id, order_by=ReportRun.created_at.desc())
                .label("recency"),
            )
            .where(
                ReportRun.report_id.in_([report.id for report in reports]),
                ReportRun.status.in_([RunStatus.SUCCEEDED, RunStatus.FAILED]),
            )
            .subquery()
        )
        rows = await context.session.execute(
            select(ranked.c.report_id, ranked.c.status, ranked.c.items_selected, ranked.c.finished_at)
            .where(ranked.c.recency == 1)
        )
        last_runs = {
            report_id: ReportLastRun(status=status.value, items_selected=items_selected, finished_at=finished_at)
            for report_id, status, items_selected, finished_at in rows.all()
        }

    credential = (
        await context.session.execute(
            select(
                LLMCredential.key_mask,
                LLMCredential.validation_status,
                LLMCredential.last_validated_at,
            ).where(
                LLMCredential.user_id == context.user.id,
                LLMCredential.provider == "deepseek",
            )
        )
    ).one_or_none()
    deepseek = DeepSeekCredentialStatus(present=False)
    if credential is not None:
        deepseek = DeepSeekCredentialStatus(
            present=True,
            key_mask=credential.key_mask,
            validation_status=credential.validation_status.value,
            last_validated_at=credential.last_validated_at,
        )

    return BootstrapResponse(
        user=UserSummary(
            telegram_user_id=context.user.telegram_user_id,
            language=context.user.language,
            timezone=context.user.timezone,
        ),
        reports=[
            ReportSummary(
                id=report.id,
                name=report.name,
                enabled=report.enabled,
                next_run_at=report.next_run_at,
                source_count=source_counts.get(report.id, 0),
                last_run=last_runs.get(report.id),
            )
            for report in reports
        ],
        source_forms=available_source_forms(request.app.state.settings),
        schedule_kinds=["daily", "weekdays", "weekly", "cron"],
        deepseek=deepseek,
    )
