from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from fastapi.exceptions import RequestValidationError

from src.infoservice.db.repositories.reports import (
    CreateSource,
    ReportRepository,
)
from src.infoservice.settings import Settings
from src.infoservice.sources import (
    SourceCatalog,
    SourceValidationError,
    source_display_name,
)
from src.infoservice.web.dependencies import (
    AuthenticatedContext,
    get_authenticated_context,
)
from src.infoservice.web.schemas import SourceResponse, SourceWriteRequest


router = APIRouter()


def _field_error(field: str) -> RequestValidationError:
    return RequestValidationError(
        [
            {
                "type": "value_error",
                "loc": ("body", field),
                "msg": "Value error, invalid source",
                "input": None,
                "ctx": {"error": ValueError("invalid source")},
            }
        ]
    )


def _normalized_source(
    payload: SourceWriteRequest,
    settings: Settings,
    *,
    allow_unavailable_disabled: bool = False,
) -> tuple[dict[str, Any], str]:
    capability = next(
        (
            item
            for item in SourceCatalog.available(settings)
            if item.type == payload.source_type
        ),
        None,
    )
    validation_settings = settings
    if capability is None and allow_unavailable_disabled and not payload.enabled:
        capability = next(
            (
                item
                for item in SourceCatalog._CAPABILITIES
                if item.type == payload.source_type
            ),
            None,
        )
        optional_gate = {
            "twitter": "enable_twitter",
            "openbb": "enable_openbb",
        }.get(payload.source_type)
        if capability is not None and optional_gate is not None:
            validation_settings = settings.model_copy(
                update={optional_gate: True}
            )
    if capability is None:
        raise _field_error("source_type")
    parsed_input = capability.schema.model_validate(
        {**payload.config, "enabled": payload.enabled}
    )
    try:
        SourceCatalog.validate(
            payload.source_type,
            parsed_input.model_dump(),
            validation_settings,
        )
    except SourceValidationError:
        raise _field_error("config") from None
    config = parsed_input.model_dump(mode="json", exclude_none=True)
    return config, source_display_name(payload.source_type, config)


@router.get(
    "/reports/{report_id}/sources",
    response_model=list[SourceResponse],
)
async def list_sources(
    report_id: UUID,
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> list[SourceResponse]:
    sources = await ReportRepository(context.session).list_sources(
        report_id, context.user.id
    )
    return [SourceResponse.from_source(source) for source in sources]


@router.post(
    "/reports/{report_id}/sources",
    response_model=SourceResponse,
    status_code=201,
)
async def create_source(
    report_id: UUID,
    payload: SourceWriteRequest,
    request: Request,
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> SourceResponse:
    repository = ReportRepository(context.session)
    await repository.get_owned(report_id, context.user.id)
    config, display_name = _normalized_source(payload, request.app.state.settings)
    source = await repository.add_source(
        report_id,
        context.user.id,
        CreateSource(
            source_type=payload.source_type,
            display_name=display_name,
            enabled=payload.enabled,
            config=config,
        ),
    )
    return SourceResponse.from_source(source)


@router.patch("/sources/{source_id}", response_model=SourceResponse)
async def update_source(
    source_id: UUID,
    payload: SourceWriteRequest,
    request: Request,
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> SourceResponse:
    repository = ReportRepository(context.session)
    current = await repository.get_source_owned(source_id, context.user.id)
    config, display_name = _normalized_source(
        payload,
        request.app.state.settings,
        allow_unavailable_disabled=(
            not payload.enabled and payload.source_type == current.source_type
        ),
    )
    source = await repository.update_source(
        source_id,
        context.user.id,
        source_type=payload.source_type,
        display_name=display_name,
        enabled=payload.enabled,
        config=config,
    )
    return SourceResponse.from_source(source)


@router.delete("/sources/{source_id}", status_code=204)
async def delete_source(
    source_id: UUID,
    context: AuthenticatedContext = Depends(get_authenticated_context),
) -> Response:
    repository = ReportRepository(context.session)
    await repository.get_source_owned(source_id, context.user.id)
    await repository.delete_source(source_id, context.user.id)
    return Response(status_code=204)
