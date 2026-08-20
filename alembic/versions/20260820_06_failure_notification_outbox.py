"""add durable failure notifications and independent stale recovery count."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20260820_06"
down_revision = "20260820_05"
branch_labels = None
depends_on = None

failure_notification_status = postgresql.ENUM(
    "pending",
    "sending",
    "sent",
    name="failure_notification_status",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    failure_notification_status.create(bind, checkfirst=True)
    op.add_column(
        "report_runs",
        sa.Column("stale_recovery_count", sa.Integer(), server_default="0", nullable=False),
    )
    op.create_table(
        "failure_notifications",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "report_run_id",
            sa.Uuid(),
            sa.ForeignKey("report_runs.id", ondelete="SET NULL"),
        ),
        sa.Column("chat_id", sa.BigInteger(), nullable=False),
        sa.Column("report_name", sa.String(255), nullable=False),
        sa.Column("scheduled_for", sa.DateTime(timezone=True), nullable=False),
        sa.Column("timezone_name", sa.String(64), nullable=False),
        sa.Column("error_summary", sa.Text(), nullable=False),
        sa.Column(
            "status",
            failure_notification_status,
            server_default="pending",
            nullable=False,
        ),
        sa.Column("worker_id", sa.String(255)),
        sa.Column("claim_token", sa.Uuid()),
        sa.Column("claimed_at", sa.DateTime(timezone=True)),
        sa.Column(
            "available_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("attempt_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True)),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.UniqueConstraint(
            "report_run_id",
            name="uq_failure_notifications_report_run_id",
        ),
    )
    op.create_index(
        "ix_failure_notifications_claim",
        "failure_notifications",
        ["status", "available_at", "claimed_at", "created_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_failure_notifications_claim",
        table_name="failure_notifications",
    )
    op.drop_table("failure_notifications")
    op.drop_column("report_runs", "stale_recovery_count")
    failure_notification_status.drop(op.get_bind(), checkfirst=True)
