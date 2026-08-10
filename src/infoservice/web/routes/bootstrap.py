from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlalchemy import func, select

from src.infoservice.db.models import LLMCredential, Source
from src.infoservice.db.repositories.reports import ReportRepository
from src.infoservice.web.dependencies import AuthenticatedContext, get_authenticated_context
from src.infoservice.web.schemas import BootstrapResponse, DeepSeekCredentialStatus, ReportSummary, UserSummary
from src.infoservice.web.source_forms import available_source_forms


router = APIRouter()


@router.get("/bootstrap", response_model=BootstrapResponse)
async def bootstrap(
    request: Request,
    context: AuthenticatedContext = Depends(get_authenticated_context),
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
            )
            for report in reports
        ],
        source_forms=available_source_forms(request.app.state.settings),
        schedule_kinds=["daily", "weekdays", "weekly", "cron"],
        deepseek=deepseek,
    )
