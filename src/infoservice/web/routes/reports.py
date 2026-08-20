from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Response
from fastapi.exceptions import RequestValidationError

from src.infoservice.db.repositories.reports import ReportRepository
from src.infoservice.scheduling.calculator import ScheduleSpec, ScheduleValidationError, next_occurrence
from src.infoservice.web.dependencies import AuthenticatedDependency
from src.infoservice.web.schemas import ReportCreateRequest, ReportResponse, ReportUpdateRequest


router = APIRouter(prefix="/reports")


def _schedule_spec(kind: str, value: str, timezone_name: str) -> ScheduleSpec:
    try:
        return ScheduleSpec(kind, value, timezone_name)
    except ValueError as exc:
        field = (
            "schedule_value"
            if isinstance(exc, ScheduleValidationError) and not str(exc).startswith("Unknown timezone:")
            else "timezone"
        )
        raise RequestValidationError(
            [
                {
                    "type": "value_error",
                    "loc": ("body", field),
                    "msg": "Value error, invalid schedule",
                    "input": None,
                    "ctx": {"error": ValueError("invalid schedule")},
                }
            ]
        ) from None


@router.post("", response_model=ReportResponse, status_code=201)
async def create_report(
    payload: ReportCreateRequest,
    context: AuthenticatedDependency,
) -> ReportResponse:
    timezone_name = payload.timezone or context.user.timezone
    spec = _schedule_spec(payload.schedule_kind, payload.schedule_value, timezone_name)
    next_run_at = next_occurrence(spec, datetime.now(timezone.utc)) if payload.enabled else None
    report = await ReportRepository(context.session).create(
        context.user.id,
        payload.to_domain(timezone_name=timezone_name, next_run_at=next_run_at),
    )
    return ReportResponse.from_report(report)


@router.get("/{report_id}", response_model=ReportResponse)
async def get_report(
    report_id: UUID,
    context: AuthenticatedDependency,
) -> ReportResponse:
    report = await ReportRepository(context.session).get_owned(report_id, context.user.id)
    return ReportResponse.from_report(report)


@router.patch("/{report_id}", response_model=ReportResponse)
async def update_report(
    report_id: UUID,
    payload: ReportUpdateRequest,
    context: AuthenticatedDependency,
) -> ReportResponse:
    repository = ReportRepository(context.session)
    current = await repository.get_owned(report_id, context.user.id)
    effective_min = payload.min_items if payload.min_items is not None else current.min_items
    effective_max = payload.max_items if payload.max_items is not None else current.max_items
    if effective_min > effective_max:
        raise RequestValidationError(
            errors=[
                {
                    "type": "value_error",
                    "loc": ("body", "min_items"),
                    "msg": "Минимум материалов не может превышать максимум",
                    "input": payload.min_items,
                }
            ]
        )
    effective_enabled = payload.enabled if payload.enabled is not None else current.enabled
    schedule_kind = payload.schedule_kind or current.schedule_kind
    schedule_value = payload.schedule_value or current.schedule_value
    timezone_name = payload.timezone or current.timezone or context.user.timezone
    schedule_recomputed = bool(
        payload.model_fields_set & {"enabled", "schedule_kind", "schedule_value", "timezone"}
    )
    next_run_at = None
    if schedule_recomputed:
        spec = _schedule_spec(schedule_kind, schedule_value, timezone_name)
        if effective_enabled:
            next_run_at = next_occurrence(spec, datetime.now(timezone.utc))

    report = await repository.update(
        report_id,
        context.user.id,
        payload.to_domain(
            schedule_recomputed=schedule_recomputed,
            effective_enabled=effective_enabled,
            next_run_at=next_run_at,
        ),
    )
    return ReportResponse.from_report(report)


@router.delete("/{report_id}", status_code=204)
async def delete_report(
    report_id: UUID,
    context: AuthenticatedDependency,
) -> Response:
    await ReportRepository(context.session).delete(report_id, context.user.id)
    return Response(status_code=204)
