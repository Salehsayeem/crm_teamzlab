"""auth membership lookup: SECURITY DEFINER function + identity/tenant plane split

BE-FIX (2026-12-01, controller ruling — ledgered): real-boot auth was broken
end-to-end under FORCE RLS. The auth router (app/api/v1/auth.py get_db) runs
a bare SessionLocal transaction that never sets app.tenant_id — there are no
tenant claims pre-auth by design — while user_memberships is ENABLE+FORCE
RLS. Live probes under the bikri_app role:

- signup: the owner-membership INSERT violated the WITH CHECK policy
  (42501 -> envelope 409 ERR_CONFLICT).
- login / refresh / switch-workspace: the cross-tenant membership SELECT saw
  zero rows (-> 403 ERR_NO_WORKSPACE / ERR_FORBIDDEN).

Identity vs tenant plane split (the ruling):

- IDENTITY plane — otp_codes, refresh_tokens, users (plus workspaces, which
  carries no tenant_id): keyed by target/user, hold no tenant data, and are
  accessed BEFORE a tenant exists (otp request) or ACROSS tenants by design
  (login by phone/email). Verified live: none of them has row security
  enabled (relrowsecurity=false, relforcerowsecurity=false), so they are
  already readable/writable by the app role without app.tenant_id. No DDL
  here — no isolation is lost because there is no tenant column to isolate.
  This migration documents the contract; any future table in this plane must
  stay GUC-free and tenant-column-free.

- TENANT plane — user_memberships and every Phase-2 table: strict GUC RLS
  untouched. Auth's two legitimate cross-tenant needs get narrow mechanisms:

  1. signup: auth_service SETs app.tenant_id to the NEW workspace id (a
     server-created id, never client input — CLAUDE.md hard rule 1) before
     the owner-membership INSERT, so the policy WITH CHECK passes.
  2. login / refresh / switch-workspace (find a known user's memberships
     across tenants): auth_memberships_for_user(uuid) below.

Safety argument for auth_memberships_for_user (uuid):
- SECURITY DEFINER, owned by the migration role: runs with the owner's
  privileges, so the app role (NOBYPASSRLS) can read memberships pre-GUC.
- Fixed input (a single uuid), static LANGUAGE sql body — no caller-supplied
  SQL can be interpolated; the only access path is "memberships of uid".
- search_path pinned (pg_catalog first) so function/operator names in the
  body cannot be hijacked by a caller-controlled schema object.
- Returns only what auth needs (tenant_id, role, joined_at) — not full
  membership rows, and no other table is reachable through it.
- Business reads NEVER call it; it exists for the auth service only.
- EXECUTE revoked from PUBLIC and granted to bikri_app explicitly.
- Fail-closed portability note: if a deployment's migration role were not a
  superuser/BYPASSRLS role, FORCE RLS would apply to the definer owner too
  and the function would simply return zero rows — it cannot leak.

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-01
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

ROLE = "bikri_app"
FN = "auth_memberships_for_user"
FN_SIG = f"public.{FN}(uuid)"


def upgrade() -> None:
    # SECURITY DEFINER + pinned search_path: see module docstring for the
    # full safety argument. Owned by the migration role (the CREATE runs as
    # the alembic user), which is the role that owns all DDL.
    op.execute(
        f"""
        CREATE OR REPLACE FUNCTION public.{FN}(uid uuid)
        RETURNS TABLE (tenant_id uuid, role varchar, joined_at timestamptz)
        LANGUAGE sql STABLE SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $fn$
            SELECT m.tenant_id, m.role, m.joined_at
            FROM public.user_memberships m
            WHERE m.user_id = uid
              AND m.deactivated_at IS NULL
            ORDER BY m.joined_at ASC NULLS FIRST
        $fn$;
        """
    )
    # the app role gets exactly one entry point; PUBLIC loses the default grant
    op.execute(f"REVOKE ALL ON FUNCTION {FN_SIG} FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION {FN_SIG} TO {ROLE}")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION IF EXISTS {FN_SIG}")
