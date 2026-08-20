from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

from src.infoservice.db.models import Report, Source
from src.infoservice.db.repositories.reports import CreateReport, UNSET, UpdateReport

from .source_forms import SourceFormDefinition


ReportListValue = Annotated[str, Field(min_length=1, max_length=255)]
_MAX_REPORT_LIST_VALUES = 50


class UserSummary(BaseModel):
    telegram_user_id: int
    language: str
    timezone: str


class ReportLastRun(BaseModel):
    status: str
    items_selected: int
    finished_at: datetime | None


class ReportSummary(BaseModel):
    id: UUID
    name: str
    enabled: bool
    next_run_at: datetime | None
    source_count: int
    last_run: ReportLastRun | None = None


class DeepSeekCredentialStatus(BaseModel):
    present: bool
    key_mask: str | None = None
    validation_status: str | None = None
    last_validated_at: datetime | None = None


class DeepSeekCredentialRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: SecretStr = Field(min_length=1, max_length=4096)


class BootstrapResponse(BaseModel):
    user: UserSummary
    reports: list[ReportSummary]
    source_forms: list[SourceFormDefinition]
    schedule_kinds: list[str]
    deepseek: DeepSeekCredentialStatus


class ReportCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=255)
    enabled: bool = True
    language: Literal["ru", "en"] = "en"
    lookback_hours: int = Field(default=24, ge=1)
    ai_score_threshold: float = Field(default=7.0, ge=0, le=10)
    max_items: int = Field(default=10, ge=1, le=30)
    min_items: int = Field(default=3, ge=0, le=30)
    categories: list[ReportListValue] = Field(
        default_factory=list,
        max_length=_MAX_REPORT_LIST_VALUES,
    )
    exclusions: list[ReportListValue] = Field(
        default_factory=list,
        max_length=_MAX_REPORT_LIST_VALUES,
    )
    custom_instruction: str | None = Field(default=None, max_length=2000)
    schedule_kind: Literal["daily", "weekdays", "weekly", "cron"] = "daily"
    schedule_value: str = Field(default="09:00", min_length=1, max_length=128)
    timezone: str | None = Field(default=None, min_length=1, max_length=64)

    def to_domain(self, *, timezone_name: str, next_run_at: datetime | None) -> CreateReport:
        return CreateReport(
            name=self.name,
            enabled=self.enabled,
            language=self.language,
            lookback_hours=self.lookback_hours,
            ai_score_threshold=self.ai_score_threshold,
            max_items=self.max_items,
            min_items=self.min_items,
            categories=self.categories,
            exclusions=self.exclusions,
            custom_instruction=self.custom_instruction,
            schedule_kind=self.schedule_kind,
            schedule_value=self.schedule_value,
            timezone=timezone_name,
            next_run_at=next_run_at,
        )

    @model_validator(mode="after")
    def _min_items_within_max(self) -> "ReportCreateRequest":
        if self.min_items > self.max_items:
            raise ValueError("Минимум материалов не может превышать максимум")
        return self


class ReportUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(default=None, min_length=1, max_length=255)
    enabled: bool = None
    language: Literal["ru", "en"] = None
    lookback_hours: int = Field(default=None, ge=1)
    ai_score_threshold: float = Field(default=None, ge=0, le=10)
    max_items: int = Field(default=None, ge=1, le=30)
    min_items: int = Field(default=None, ge=0, le=30)
    categories: list[ReportListValue] = Field(default=None, max_length=_MAX_REPORT_LIST_VALUES)
    exclusions: list[ReportListValue] = Field(default=None, max_length=_MAX_REPORT_LIST_VALUES)
    custom_instruction: str | None = Field(default=None, max_length=2000)
    schedule_kind: Literal["daily", "weekdays", "weekly", "cron"] = None
    schedule_value: str = Field(default=None, min_length=1, max_length=128)
    timezone: str = Field(default=None, min_length=1, max_length=64)

    def to_domain(
        self,
        *,
        schedule_recomputed: bool,
        effective_enabled: bool,
        next_run_at: datetime | None,
    ) -> UpdateReport:
        return UpdateReport(
            name=self.name,
            enabled=effective_enabled if schedule_recomputed else self.enabled,
            language=self.language,
            lookback_hours=self.lookback_hours,
            ai_score_threshold=self.ai_score_threshold,
            max_items=self.max_items,
            min_items=self.min_items,
            categories=self.categories,
            exclusions=self.exclusions,
            custom_instruction=(
                self.custom_instruction if "custom_instruction" in self.model_fields_set else UNSET
            ),
            schedule_kind=self.schedule_kind,
            schedule_value=self.schedule_value,
            timezone=self.timezone,
            next_run_at=next_run_at,
        )


class ReportResponse(BaseModel):
    id: UUID
    name: str
    enabled: bool
    language: str
    lookback_hours: int
    ai_score_threshold: float
    max_items: int
    min_items: int
    categories: list[str]
    exclusions: list[str]
    custom_instruction: str | None
    schedule_kind: str
    schedule_value: str
    timezone: str | None
    next_run_at: datetime | None

    @classmethod
    def from_report(cls, report: Report) -> ReportResponse:
        return cls(
            id=report.id,
            name=report.name,
            enabled=report.enabled,
            language=report.language,
            lookback_hours=report.lookback_hours,
            ai_score_threshold=report.ai_score_threshold,
            max_items=report.max_items,
            min_items=report.min_items,
            categories=report.categories,
            exclusions=report.exclusions,
            custom_instruction=report.custom_instruction,
            schedule_kind=report.schedule_kind,
            schedule_value=report.schedule_value,
            timezone=report.timezone,
            next_run_at=report.next_run_at,
        )


class SourceWriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_type: str = Field(min_length=1, max_length=64)
    enabled: bool = True
    config: dict[str, Any]


class SourceResponse(BaseModel):
    id: UUID
    report_id: UUID
    source_type: str
    display_name: str
    enabled: bool
    config: dict[str, Any]

    @classmethod
    def from_source(cls, source: Source) -> SourceResponse:
        return cls(
            id=source.id,
            report_id=source.report_id,
            source_type=source.source_type,
            display_name=source.display_name,
            enabled=source.enabled,
            config=source.config,
        )
