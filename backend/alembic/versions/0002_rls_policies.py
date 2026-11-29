"""rls: app runtime role, grants, tenant policies on Phase 1 tenant tables

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

ROLE = "bikri_app"
# era-correct inline list (R-P18): at this revision only user_memberships
# existed — Phase-2 policies land in their own later migrations. Do NOT
# iterate the mutable TENANT_TABLES registry from inside a migration.
TENANT_TABLES: list[str] = ["user_memberships"]


def _add_tenant_policy(table: str) -> str:
    # the DDL exactly as this revision originally ran it; superseded by
    # 0003/0007/0008 (text-comparison policies) — final chain state is
    # identical for fresh databases.
    return (
        f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY; "
        f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY; "
        f"CREATE POLICY tenant_isolation ON {table} "
        f"USING (tenant_id = current_setting('app.tenant_id')::uuid) "
        f"WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid)"
    )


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
        op.execute(_add_tenant_policy(table))


def downgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
    op.execute(
        f"REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM {ROLE}"
    )
    op.execute(f"REVOKE USAGE ON SCHEMA public FROM {ROLE}")
