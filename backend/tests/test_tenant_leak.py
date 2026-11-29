"""P1.4 tenant-leak tests — CI-blocking (05_Schema §3); skipped locally (R-P06).

Proves, against real pg16 with the bikri_app (NOBYPASSRLS) role:
(a) no app.tenant_id set -> 0 rows;
(b) SET LOCAL tenant A -> only A's rows visible;
(c) inserting a row for tenant B while scoped to A violates the policy;
(d) the tenant_session dependency scopes API access: cross-tenant id -> 404.
"""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER = "33333333-3333-4333-8333-333333333333"
PHONE = "+8801700000000"


@pytest.fixture()
def seeded(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES "
                "(:a, 'A'), (:b, 'B')"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": USER, "p": PHONE},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES "
                "(:a, :u, 'owner'), (:b, :u, 'member')"
            ),
            {"a": TENANT_A, "b": TENANT_B, "u": USER},
        )
    yield
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM user_memberships"))
        conn.execute(text("DELETE FROM users"))
        conn.execute(text("DELETE FROM workspaces"))


def test_no_tenant_guc_zero_rows(pg_engines, seeded):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        count = conn.execute(text("SELECT count(*) FROM user_memberships")).scalar()
        assert count == 0


def test_set_local_sees_only_own_tenant(pg_engines, seeded):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            rows = conn.execute(
                text("SELECT tenant_id FROM user_memberships")
            ).fetchall()
            assert {str(r[0]) for r in rows} == {TENANT_A}


def test_insert_other_tenant_violates_policy(pg_engines, seeded):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            with pytest.raises(ProgrammingError):
                conn.execute(
                    text(
                        "INSERT INTO user_memberships (tenant_id, user_id, role) "
                        "VALUES (:t, :u, 'member')"
                    ),
                    {"t": TENANT_B, "u": USER},
                )


@pytest.fixture()
def api_client(migrated_db, pg_engines):  # noqa: F811
    # str(engine.url) masks the password — pass the env through untouched
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    # lazy engines honor env at first use; drop cached engines + settings
    get_settings.cache_clear()
    reset_engines()

    from fastapi import Depends, FastAPI, HTTPException
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession

    import app.core.tenant as tenant_mod
    from app.core.tenant import TenantClaims
    from app.db.repository import TenantRepository
    from app.models import UserMembership

    def fake_claims() -> TenantClaims:
        return TenantClaims(sub=uuid.UUID(USER), tid=uuid.UUID(TENANT_A), role="owner")

    app = FastAPI()
    app.dependency_overrides[tenant_mod.get_claims] = fake_claims

    @app.get("/memberships/{mid}")
    async def get_membership(
        mid: uuid.UUID,
        claims: TenantClaims = Depends(fake_claims),
        session: AsyncSession = Depends(tenant_mod.tenant_session),
    ) -> dict[str, str]:
        repo = TenantRepository(session, claims.tid)
        stmt = repo.tenant_filter(
            UserMembership,
            select(UserMembership).where(UserMembership.id == mid),
        )
        row = (await session.execute(stmt)).scalar_one_or_none()
        if row is None:
            raise HTTPException(status_code=404, detail="not found")
        return {"id": str(row.id), "tenant_id": str(row.tenant_id)}

    with TestClient(app) as client:
        yield client

    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    from app.db.session import reset_engines

    reset_engines()


def test_api_returns_own_tenant_row(api_client, pg_engines, seeded):  # noqa: F811
    admin, _app = pg_engines
    with admin.connect() as conn:
        mid = conn.execute(
            text(
                "SELECT id FROM user_memberships WHERE tenant_id = :t AND user_id = :u"
            ),
            {"t": TENANT_A, "u": USER},
        ).scalar()
    resp = api_client.get(f"/memberships/{mid}")
    assert resp.status_code == 200
    assert resp.json()["tenant_id"] == TENANT_A


def test_api_cross_tenant_id_is_404(api_client, pg_engines, seeded):  # noqa: F811
    admin, _app = pg_engines
    with admin.connect() as conn:
        mid = conn.execute(
            text(
                "SELECT id FROM user_memberships WHERE tenant_id = :t AND user_id = :u"
            ),
            {"t": TENANT_B, "u": USER},
        ).scalar()
    resp = api_client.get(f"/memberships/{mid}")
    assert resp.status_code == 404
