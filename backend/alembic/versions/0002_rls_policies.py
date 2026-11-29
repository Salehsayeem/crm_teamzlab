"""rls: app runtime role, grants, tenant policies on Phase 1 tenant tables

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op
from app.db.rls import TENANT_TABLES, add_tenant_policy

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

ROLE = "bikri_app"


def upgrade() -> None:
    # app runtime role: never bypassrls (05_Schema §3). Created NOLOGIN if
    # absent — deploy/CI grants LOGIN with a managed password before running
    # migrations. The alembic connection user is the migration role.
    op.execute(
        f"DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{ROLE}') "
        f"THEN CREATE ROLE {ROLE} NOBYPASSRLS; "
        f"ELSE ALTER ROLE {ROLE} NOBYPASSRLS; END IF; END $$;"
    )
    op.execute(f"GRANT USAGE ON SCHEMA public TO {ROLE}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {ROLE}")
    # future migrations create tables as the migration role — keep grants current
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public "
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {ROLE}"
    )
    for table in TENANT_TABLES:
        op.execute(add_tenant_policy(table))


def downgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
    op.execute(
        f"REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM {ROLE}"
    )
    op.execute(f"REVOKE USAGE ON SCHEMA public FROM {ROLE}")
