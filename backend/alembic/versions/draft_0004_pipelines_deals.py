"""pipelines, stages, deals + RLS policies + stage-pipeline trigger — DRAFT

CONTROLLER-RECHAIN: down_revision points at 0002 for this slice's CI; the
controller re-chains this draft after the parallel Phase-2 drafts land and
wires Deal/Stage/Pipeline into app.models.__init__ + routers into app.main.
deals.contact_id FK → contacts lands on that re-chain (contacts table does not
exist while this draft runs).

Revision ID: 0004
Revises: 0002
Create Date: 2026-11-29

"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0004"
down_revision: str | None = "draft_0003"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)

# locked: stage must belong to the deal's pipeline (05_Schema §2 deals) — the
# service validates too; the DB is the backstop
TRIGGER_DDL = """
CREATE FUNCTION deals_stage_in_pipeline() RETURNS trigger AS $$
BEGIN
    IF (SELECT pipeline_id FROM stages WHERE id = NEW.stage_id)
        IS DISTINCT FROM NEW.pipeline_id THEN
        RAISE EXCEPTION 'stage % is not in pipeline %', NEW.stage_id, NEW.pipeline_id;
    END IF;
    RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_deals_stage_pipeline BEFORE INSERT OR UPDATE ON deals
FOR EACH ROW EXECUTE FUNCTION deals_stage_in_pipeline();
"""


def upgrade() -> None:
    op.create_table(
        "pipelines",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("archived_at", TZ, nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_pipelines_tenant_id_workspaces")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_pipelines")),
    )

    op.create_table(
        "stages",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("pipeline_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("probability", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_stages_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["pipeline_id"], ["pipelines.id"], name=op.f("fk_stages_pipeline_id_pipelines")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_stages")),
        sa.CheckConstraint(
            "position >= 1 AND position <= 15", name=op.f("ck_stages_stages_position_check")
        ),
        sa.CheckConstraint(
            "probability >= 0 AND probability <= 100",
            name=op.f("ck_stages_stages_probability_check"),
        ),
    )
    op.create_index(
        "ix_stages_pipeline_position", "stages", ["pipeline_id", "position"], unique=False
    )

    op.create_table(
        "deals",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("value", sa.Numeric(14, 2), server_default=sa.text("0"), nullable=False),
        sa.Column("pipeline_id", sa.Uuid(), nullable=False),
        sa.Column("stage_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(6), server_default="open", nullable=False),
        sa.Column("owner_id", sa.Uuid(), nullable=False),
        sa.Column("contact_id", sa.Uuid(), nullable=True),
        sa.Column("source", sa.String(40), nullable=True),
        sa.Column("expected_close_at", sa.Date(), nullable=True),
        sa.Column("closed_at", TZ, nullable=True),
        sa.Column("lost_reason", sa.String(40), nullable=True),
        sa.Column(
            "custom",
            postgresql.JSONB(),
            server_default=sa.text("'{}'::jsonb"),
            nullable=False,
        ),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("deleted_at", TZ, nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_deals_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["pipeline_id"], ["pipelines.id"], name=op.f("fk_deals_pipeline_id_pipelines")
        ),
        sa.ForeignKeyConstraint(
            ["stage_id"], ["stages.id"], name=op.f("fk_deals_stage_id_stages")
        ),
        sa.ForeignKeyConstraint(
            ["owner_id"], ["users.id"], name=op.f("fk_deals_owner_id_users")
        ),
        sa.ForeignKeyConstraint(
            ["created_by"], ["users.id"], name=op.f("fk_deals_created_by_users")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_deals")),
        sa.CheckConstraint(
            "status IN ('open', 'won', 'lost')", name=op.f("ck_deals_deals_status_check")
        ),
        sa.CheckConstraint("value >= 0", name=op.f("ck_deals_deals_value_check")),
        sa.CheckConstraint(
            "status <> 'lost' OR lost_reason IS NOT NULL",
            name=op.f("ck_deals_deals_lost_reason_check"),
        ),
    )
    op.create_index(
        "ix_deals_tenant_pipeline_stage_open",
        "deals",
        ["tenant_id", "pipeline_id", "stage_id"],
        unique=False,
        postgresql_where=sa.text("status = 'open'"),
    )
    op.create_index(
        "ix_deals_tenant_owner_status", "deals", ["tenant_id", "owner_id", "status"], unique=False
    )
    op.create_index(
        "ix_deals_tenant_expected_close", "deals", ["tenant_id", "expected_close_at"], unique=False
    )

    for table in ("pipelines", "stages", "deals"):
        op.execute(add_tenant_policy(table))
    op.execute(TRIGGER_DDL)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_deals_stage_pipeline ON deals")
    op.execute("DROP FUNCTION IF EXISTS deals_stage_in_pipeline()")
    for table in ("deals", "stages", "pipelines"):
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
    op.drop_index("ix_deals_tenant_expected_close", table_name="deals")
    op.drop_index("ix_deals_tenant_owner_status", table_name="deals")
    op.drop_index("ix_deals_tenant_pipeline_stage_open", table_name="deals")
    op.drop_table("deals")
    op.drop_index("ix_stages_pipeline_position", table_name="stages")
    op.drop_table("stages")
    op.drop_table("pipelines")
