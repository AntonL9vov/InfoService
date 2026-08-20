"""Add report min_items and per-run score diagnostics.

Revision ID: 20260820_05
Revises: 20260721_04
Create Date: 2026-08-20
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "20260820_05"
down_revision = "20260721_04"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("reports", sa.Column("min_items", sa.Integer(), nullable=False, server_default="3"))
    op.create_check_constraint("ck_reports_min_items", "reports", "min_items >= 0 AND min_items <= 30")
    op.add_column("report_runs", sa.Column("score_debug", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("report_runs", "score_debug")
    op.drop_constraint("ck_reports_min_items", "reports")
    op.drop_column("reports", "min_items")
