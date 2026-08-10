from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel

from .source_forms import SourceFormDefinition


class UserSummary(BaseModel):
    telegram_user_id: int
    language: str
    timezone: str


class ReportSummary(BaseModel):
    id: UUID
    name: str
    enabled: bool
    next_run_at: datetime | None
    source_count: int


class DeepSeekCredentialStatus(BaseModel):
    present: bool
    key_mask: str | None = None
    validation_status: str | None = None
    last_validated_at: datetime | None = None


class BootstrapResponse(BaseModel):
    user: UserSummary
    reports: list[ReportSummary]
    source_forms: list[SourceFormDefinition]
    schedule_kinds: list[str]
    deepseek: DeepSeekCredentialStatus
