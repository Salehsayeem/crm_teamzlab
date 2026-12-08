"""P2.1–P2.6 contacts API — contract tests on a local app (fakes; no main.py
wiring: the controller mounts the router) + DB round-trips (R-P06: CI runs
them on pg16 against the draft migration)."""

import asyncio
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_guc_sql, tenant_session
from app.services import contacts_service
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401 — R-P06 fixtures

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER = "33333333-3333-4333-8333-333333333333"
TID = uuid.UUID(TENANT_A)
UID = uuid.UUID(USER)


# ---------------------------------------------------------------------------
# Contract harness: local FastAPI app + dependency_overrides + service fakes
# ---------------------------------------------------------------------------


def _build_app() -> FastAPI:
    from app.api.v1.contacts import router

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(router, prefix="/api/v1")
    return app


def _client_for(role: str, app: FastAPI) -> TestClient:
    claims = TenantClaims(sub=UID, tid=TID, role=role)

    async def fake_session():
        yield object()  # services are faked; the session is never touched

    app.dependency_overrides[get_claims] = lambda: claims
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def test_create_contact_owner_ok(monkeypatch):
    seen: dict = {}

    async def fake_create(session, tid, payload, created_by):
        seen["tid"], seen["payload"], seen["created_by"] = tid, payload, created_by
        return {"id": "c-1", "name": payload["name"]}

    monkeypatch.setattr(contacts_service, "create_contact", fake_create)
    app = _build_app()
    resp = _client_for("owner", app).post(
        "/api/v1/contacts",
        json={"name": "Ayesha", "primary_phone": "+8801700000001", "tags": ["vip"]},
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"id": "c-1", "name": "Ayesha"}}
    assert seen["tid"] == TID and seen["created_by"] == UID  # tenant from JWT only


def test_create_contact_viewer_forbidden(monkeypatch):
    calls = []

    async def fake_create(*a, **k):
        calls.append(a)
        return {}

    monkeypatch.setattr(contacts_service, "create_contact", fake_create)
    app = _build_app()
    resp = _client_for("viewer", app).post("/api/v1/contacts", json={"name": "X"})
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    assert not calls


def test_list_contacts_viewer_allowed(monkeypatch):
    async def fake_list(session, tid, **kw):
        return {"items": [{"id": "c-1", "name": "A"}], "next_cursor": None}

    monkeypatch.setattr(contacts_service, "list_contacts", fake_list)
    app = _build_app()
    resp = _client_for("viewer", app).get(
        "/api/v1/contacts", params={"query": "a", "tag": "vip", "limit": 5}
    )
    assert resp.status_code == 200
    assert resp.json()["ok"] is True and len(resp.json()["data"]["items"]) == 1


def test_get_contact_not_found_envelope(monkeypatch):
    async def fake_get(session, tid, contact_id):
        raise ApiError("ERR_NOT_FOUND", "contact not found", 404)

    monkeypatch.setattr(contacts_service, "get_contact", fake_get)
    app = _build_app()
    resp = _client_for("member", app).get(f"/api/v1/contacts/{uuid.uuid4()}")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_update_contact_member_ok(monkeypatch):
    async def fake_update(session, tid, cid, patch, user_id):
        return {"id": str(cid), "name": patch.get("name", "?")}

    monkeypatch.setattr(contacts_service, "update_contact", fake_update)
    app = _build_app()
    resp = _client_for("member", app).patch(
        f"/api/v1/contacts/{uuid.uuid4()}", json={"name": "Renamed"}
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["name"] == "Renamed"


def test_delete_contact_viewer_forbidden(monkeypatch):
    async def fake_delete(*a):
        return {}

    monkeypatch.setattr(contacts_service, "soft_delete_contact", fake_delete)
    app = _build_app()
    resp = _client_for("viewer", app).delete(f"/api/v1/contacts/{uuid.uuid4()}")
    assert resp.status_code == 403


def test_bulk_invalid_action_rejected_before_service(monkeypatch):
    calls = []

    async def fake_bulk(*a, **k):
        calls.append(a)
        return {"updated": 0}

    monkeypatch.setattr(contacts_service, "bulk_apply", fake_bulk)
    app = _build_app()
    resp = _client_for("owner", app).post(
        "/api/v1/contacts/bulk", json={"action": "nuke", "ids": [str(uuid.uuid4())]}
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_INVALID_BULK_ACTION"
    assert not calls  # router-side validation fires before any write


def test_bulk_member_ok_envelope(monkeypatch):
    async def fake_bulk(session, tid, action, ids, owner_id, tags, actor_id):
        return {"updated": 2}

    monkeypatch.setattr(contacts_service, "bulk_apply", fake_bulk)
    app = _build_app()
    resp = _client_for("member", app).post(
        "/api/v1/contacts/bulk",
        json={"action": "tag", "ids": [str(uuid.uuid4())], "tags": ["vip"]},
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"updated": 2}}


def test_bulk_viewer_forbidden():
    app = _build_app()
    resp = _client_for("viewer", app).post(
        "/api/v1/contacts/bulk", json={"action": "delete", "ids": [str(uuid.uuid4())]}
    )
    assert resp.status_code == 403


def test_companies_crud_gates(monkeypatch):
    async def fake_create(session, tid, payload, created_by):
        return {"id": "co-1", "name": payload["name"]}

    async def fake_list(session, tid, **kw):
        return {"items": [], "next_cursor": None}

    monkeypatch.setattr(contacts_service, "create_company", fake_create)
    monkeypatch.setattr(contacts_service, "list_companies", fake_list)
    app = _build_app()
    member = _client_for("member", app)
    resp = member.post("/api/v1/companies", json={"name": "ACME"})
    assert resp.status_code == 200 and resp.json()["data"]["id"] == "co-1"
    viewer = _client_for("viewer", app)
    assert viewer.post("/api/v1/companies", json={"name": "X"}).status_code == 403
    assert viewer.get("/api/v1/companies").status_code == 200  # read allowed


def test_custom_fields_gates(monkeypatch):
    async def fake_create(session, tid, payload):
        return {"id": "f-1", "key": payload["key"]}

    async def fake_list(session, tid, entity):
        return [{"key": "membership_no", "entity": entity}]

    monkeypatch.setattr(contacts_service, "create_custom_field", fake_create)
    monkeypatch.setattr(contacts_service, "list_custom_fields", fake_list)
    app = _build_app()
    member = _client_for("member", app)
    resp = member.post(
        "/api/v1/custom-fields",
        json={"entity": "contact", "key": "membership_no", "label": "মেম্বার নং", "type": "text"},
    )
    assert resp.status_code == 200
    viewer = _client_for("viewer", app)
    assert (
        viewer.post(
            "/api/v1/custom-fields",
            json={"entity": "contact", "key": "k", "label": "L", "type": "text"},
        ).status_code
        == 403
    )
    assert viewer.get("/api/v1/custom-fields", params={"entity": "contact"}).status_code == 200


def test_template_download():
    app = _build_app()
    # 02_AppFlow §3: template ships .xlsx (default) with the .csv path kept
    resp = _client_for("viewer", app).get("/api/v1/imports/template")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert "contacts-template.xlsx" in resp.headers["content-disposition"]
    csv_resp = _client_for("viewer", app).get("/api/v1/imports/template", params={"fmt": "csv"})
    assert csv_resp.status_code == 200
    assert csv_resp.headers["content-type"].startswith("text/csv")
    assert "name,primary_phone" in csv_resp.text


def test_export_member_ok(monkeypatch):
    async def fake_export(session, tid, **kw):
        return "name,primary_phone\nA,+8801700000001\n", "cursor-2"

    monkeypatch.setattr(contacts_service, "export_page", fake_export)
    app = _build_app()
    resp = _client_for("viewer", app).get(  # export is a read
        "/api/v1/contacts/export", params={"limit": 10000}
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/csv")
    assert resp.headers["X-Next-Cursor"] == "cursor-2"
    assert "A" in resp.text


def test_import_upload_member_ok(monkeypatch):
    async def fake_create_import(
        session, tid, created_by, filename, content, entity, mapping, on_duplicate="skip"
    ):
        return {
            "job_id": "j-1",
            "status": "mapping",
            "total_rows": 500,
            "columns": ["name", "phone"],
            "suggested_mapping": {"name": "name", "phone": "primary_phone"},
            "preview": [],
        }

    monkeypatch.setattr(contacts_service, "create_import", fake_create_import)
    app = _build_app()
    resp = _client_for("member", app).post(
        "/api/v1/imports",
        content=b"name,phone\nA,+8801700000001\n",
        params={"entity": "contact"},
        headers={"content-type": "text/csv"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["status"] == "mapping"


def test_import_upload_viewer_forbidden():
    app = _build_app()
    resp = _client_for("viewer", app).post(
        "/api/v1/imports",
        content=b"name\nA\n",
        params={"entity": "contact"},
        headers={"content-type": "text/csv"},
    )
    assert resp.status_code == 403


def test_import_upload_empty_body_is_enveloped():
    app = _build_app()
    resp = _client_for("member", app).post(
        "/api/v1/imports", content=b"", params={"entity": "contact"}
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_IMPORT_EMPTY_FILE"


def test_import_mapping_and_status_endpoints(monkeypatch):
    async def fake_apply(session, tid, user_id, job_id, mapping, on_duplicate="skip"):
        return {"job_id": str(job_id), "status": "pending"}

    async def fake_get(session, tid, job_id):
        return {"job_id": str(job_id), "status": "running", "total_rows": 10}

    async def fake_errors(session, tid, job_id):
        return [{"row_number": 3, "error_code": "ERR_PHONE_INVALID", "column_name": "phone"}]

    monkeypatch.setattr(contacts_service, "apply_import_mapping", fake_apply)
    monkeypatch.setattr(contacts_service, "get_import", fake_get)
    monkeypatch.setattr(contacts_service, "list_import_errors", fake_errors)
    app = _build_app()
    client = _client_for("member", app)
    jid = uuid.uuid4()
    resp = client.post(f"/api/v1/imports/{jid}/mapping", json={"mapping": {"name": "name"}})
    assert resp.status_code == 200 and resp.json()["data"]["status"] == "pending"
    assert client.get(f"/api/v1/imports/{jid}").json()["data"]["status"] == "running"
    errs = client.get(f"/api/v1/imports/{jid}/errors")
    assert errs.status_code == 200 and errs.json()["data"][0]["row_number"] == 3


# ---------------------------------------------------------------------------
# DB round-trips — R-P06: skipped locally, CI-blocking on pg16
# ---------------------------------------------------------------------------


@pytest.fixture()
def crm_seeded(pg_engines, migrated_db):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B')"),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": USER, "p": "+8801700000099"},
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
        for table in (
            "import_row_errors",
            "import_jobs",
            "contacts",
            "companies",
            "custom_fields",
            "user_memberships",
            "users",
            "workspaces",
        ):
            conn.execute(text(f"DELETE FROM {table}"))


@pytest.fixture()
def async_app_engine(pg_engines):  # noqa: F811 — fixture import pattern
    """Returns in_tx(tid, body): runs body(session) in one transaction with
    app.tenant_id SET LOCAL — the same contract as tenant_session."""
    _admin, app_engine = pg_engines
    url = app_engine.url.render_as_string(hide_password=False)
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(url)

    async def in_tx_impl(tid, body):
        maker = async_sessionmaker(engine, expire_on_commit=False)
        async with maker() as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
                return await body(session)

    def in_tx(tid, body):
        import asyncio

        return asyncio.run(in_tx_impl(tid, body))

    yield in_tx
    asyncio.run(engine.dispose())


def test_db_migration_indexes(pg_engines, crm_seeded):  # noqa: F811
    admin, _app = pg_engines
    with admin.connect() as conn:
        defs = " | ".join(
            str(r[0])
            for r in conn.execute(
                text("SELECT indexdef FROM pg_indexes WHERE tablename='contacts'")
            )
        )
    assert "deleted_at IS NULL" in defs and "primary_phone IS NOT NULL" in defs
    assert "gin" in defs.lower()


def test_db_contact_create_and_dedupe(async_app_engine, crm_seeded):  # noqa: F811
    async def body(session):
        c1 = await contacts_service.create_contact(
            session, TID, {"name": "A", "primary_phone": "+8801700000001"}, UID
        )
        try:
            await contacts_service.create_contact(
                session, TID, {"name": "Dup", "primary_phone": "+8801700000001"}, UID
            )
            raise AssertionError("duplicate accepted")
        except ApiError as exc:
            assert exc.code == "ERR_DUPLICATE_PHONE" and exc.status == 409
        again = await contacts_service.get_contact(session, TID, uuid.UUID(c1["id"]))
        assert again["name"] == "A"  # tx alive after the rejected savepoint
        return c1

    c1 = async_app_engine(TENANT_A, body)
    assert c1["primary_phone"] == "+8801700000001"


def test_db_soft_delete_hides_contact(async_app_engine, crm_seeded):  # noqa: F811
    async def body(session):
        c = await contacts_service.create_contact(session, TID, {"name": "Gone"}, UID)
        out = await contacts_service.soft_delete_contact(session, TID, uuid.UUID(c["id"]))
        assert out["deleted"] is True
        try:
            await contacts_service.get_contact(session, TID, uuid.UUID(c["id"]))
            raise AssertionError("soft-deleted contact still readable")
        except ApiError as exc:
            assert exc.code == "ERR_NOT_FOUND"
        listed = await contacts_service.list_contacts(session, TID)
        assert listed["items"] == []

    async_app_engine(TENANT_A, body)


def test_db_cross_tenant_contact_not_found(async_app_engine, crm_seeded):  # noqa: F811
    store: dict = {}

    async def create(session):
        c = await contacts_service.create_contact(session, TID, {"name": "Secret"}, UID)
        store["cid"] = uuid.UUID(c["id"])
        return c

    async def fetch_b(session):
        try:
            await contacts_service.get_contact(session, uuid.UUID(TENANT_B), store["cid"])
            raise AssertionError("cross-tenant read succeeded")
        except ApiError as exc:
            assert exc.code == "ERR_NOT_FOUND"
        listed = await contacts_service.list_contacts(session, uuid.UUID(TENANT_B))
        assert listed["items"] == []

    async_app_engine(TENANT_A, create)
    async_app_engine(TENANT_B, fetch_b)


def test_db_list_search_filter_cursor(async_app_engine, crm_seeded):  # noqa: F811
    async def body(session):
        for i, tag in enumerate(["vip", "vip", "retail"]):
            await contacts_service.create_contact(
                session,
                TID,
                {
                    "name": f"Cust {i}",
                    "primary_phone": f"+88017000010{i:02d}",
                    "tags": [tag],
                },
                UID,
            )
        got = await contacts_service.create_contact(
            session, TID, {"name": "Ownered", "owner_id": UID}, UID
        )
        assert got["owner_id"] == str(UID)

        by_query = await contacts_service.list_contacts(session, TID, query="Cust 1")
        assert [i["name"] for i in by_query["items"]] == ["Cust 1"]
        by_tag = await contacts_service.list_contacts(session, TID, tag="vip")
        assert len(by_tag["items"]) == 2
        by_owner = await contacts_service.list_contacts(session, TID, owner_id=UID)
        assert [i["name"] for i in by_owner["items"]] == ["Ownered"]

        page1 = await contacts_service.list_contacts(session, TID, limit=2)
        assert len(page1["items"]) == 2 and page1["next_cursor"]
        page2 = await contacts_service.list_contacts(
            session, TID, limit=2, cursor=page1["next_cursor"]
        )
        names = [i["name"] for i in page1["items"] + page2["items"]]
        assert len(names) == len(set(names)) == 4  # keyset continuation, no dupes

    async_app_engine(TENANT_A, body)


def test_db_custom_field_required_blocks_contact(async_app_engine, crm_seeded):  # noqa: F811
    async def body(session):
        await contacts_service.create_custom_field(
            session,
            TID,
            {
                "entity": "contact",
                "key": "membership_no",
                "label": "মেম্বার নং",
                "type": "text",
                "required": True,
            },
        )
        try:
            await contacts_service.create_contact(session, TID, {"name": "NoField"}, UID)
            raise AssertionError("missing required custom field accepted")
        except ApiError as exc:
            assert exc.code == "ERR_CUSTOM_FIELD_REQUIRED"
        ok = await contacts_service.create_contact(
            session, TID, {"name": "WithField", "custom": {"membership_no": "M-1"}}, UID
        )
        assert ok["custom"] == {"membership_no": "M-1"}
        try:
            await contacts_service.create_contact(
                session, TID, {"name": "Bad", "custom": {"ghost": 1}}, UID
            )
            raise AssertionError("unknown custom field accepted")
        except ApiError as exc:
            assert exc.code == "ERR_CUSTOM_FIELD_UNKNOWN"

    async_app_engine(TENANT_A, body)


def test_db_bulk_actions_via_api(pg_engines, crm_seeded, async_app_engine):  # noqa: F811
    _admin, app_engine = pg_engines
    url = app_engine.url.render_as_string(hide_password=False)

    async def seed(session):
        return await contacts_service.create_contact(session, TID, {"name": "BulkMe"}, UID)

    c = async_app_engine(TENANT_A, seed)

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(url)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def scoped_session():
        async with maker() as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(TID)))
                yield session

    app = _build_app()
    app.dependency_overrides[get_claims] = lambda: TenantClaims(sub=UID, tid=TID, role="owner")
    app.dependency_overrides[tenant_session] = scoped_session
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/contacts/bulk",
            json={"action": "tag", "ids": [c["id"]], "tags": ["vip", "vip"]},
        )
        assert resp.status_code == 200 and resp.json()["data"]["updated"] == 1
        resp = client.post(
            "/api/v1/contacts/bulk",
            json={"action": "assign_owner", "ids": [c["id"]], "owner_id": USER},
        )
        assert resp.status_code == 200
        resp = client.post("/api/v1/contacts/bulk", json={"action": "delete", "ids": [c["id"]]})
        assert resp.status_code == 200

    async def verify(session):
        got = await contacts_service.list_contacts(session, TID, tag="vip")
        assert got["items"] == []  # soft-deleted by the bulk action
        listed_all = await contacts_service.list_contacts(session, TID)
        assert listed_all["items"] == []

    async_app_engine(TENANT_A, verify)
    asyncio.run(engine.dispose())


def test_db_delete_contact_writes_audit_actor(pg_engines, crm_seeded, async_app_engine):  # noqa: F811
    """T3 (BE-SWEEP): DELETE /contacts/{id} lands contact.delete with
    actor_id = claims.sub (pre-fix the route never passed it — actor NULL)."""
    admin, app_engine = pg_engines
    url = app_engine.url.render_as_string(hide_password=False)

    async def seed(session):
        return await contacts_service.create_contact(session, TID, {"name": "AuditMe"}, UID)

    c = async_app_engine(TENANT_A, seed)

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(url)
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def scoped_session():
        async with maker() as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(TID)))
                yield session

    app = _build_app()
    app.dependency_overrides[get_claims] = lambda: TenantClaims(sub=UID, tid=TID, role="owner")
    app.dependency_overrides[tenant_session] = scoped_session
    with TestClient(app) as client:
        resp = client.delete(f"/api/v1/contacts/{c['id']}")
        assert resp.status_code == 200, resp.text[:300]

    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT action, actor_id, entity_id FROM audit_logs WHERE entity_id = :c"),
            {"c": c["id"]},
        ).one()
    assert row[0] == "contact.delete"
    assert str(row[1]) == USER  # claims.sub threaded through the route (T3)
    assert str(row[2]) == c["id"]
    asyncio.run(engine.dispose())


def test_db_run_import_job(pg_engines, crm_seeded):  # noqa: F811
    admin, app_engine = pg_engines
    job_id = "44444444-4444-4444-8444-444444444444"
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_jobs (id, tenant_id, created_by, entity, status, total_rows) "
                "VALUES (:j, :t, :u, 'contact', 'pending', 3)"
            ),
            {"j": job_id, "t": TENANT_A, "u": USER},
        )
    rows = [
        {"name": "Ok Guy", "phone": "+8801700000031", "company": "ACME"},
        {"name": "Dup Guy", "phone": "+8801700000031", "company": ""},
        {"name": "Bad Phone", "phone": "call-084", "company": ""},
    ]
    mapping = {"name": "name", "phone": "primary_phone", "company": "company"}

    sync_maker = sessionmaker(bind=app_engine, expire_on_commit=False)
    with sync_maker() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(TID)))
            contacts_service.run_import(session, TID, uuid.UUID(job_id), rows, mapping, UID)

    with admin.connect() as conn:
        job = conn.execute(
            text(
                "SELECT status, total_rows, imported_rows, skipped_rows, failed_rows "
                "FROM import_jobs WHERE id=:j"
            ),
            {"j": job_id},
        ).one()
        assert job.status == "done"
        assert (
            job.total_rows, job.imported_rows, job.skipped_rows, job.failed_rows
        ) == (3, 1, 1, 1)
        codes = {r[0] for r in conn.execute(text("SELECT error_code FROM import_row_errors"))}
        assert codes == {"ERR_DUPLICATE_PHONE", "ERR_PHONE_INVALID"}
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 1
        companies = conn.execute(text("SELECT name FROM companies")).scalars().all()
        assert companies == ["ACME"]  # auto-created


def test_db_export_chunked_cursor(async_app_engine, crm_seeded):  # noqa: F811
    # fresh tenant: the export must see ONLY this test's rows (suite isolation)
    tenant = str(uuid.uuid4())

    async def body(session):
        await session.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p) ON CONFLICT DO NOTHING"),
            {"u": UID, "p": "+8801700002099"},
        )
        await session.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:t, 'ExportT') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"t": tenant},
        )
        await session.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'owner') ON CONFLICT DO NOTHING"
            ),
            {"t": tenant, "u": UID},
        )
        for i in range(3):
            await contacts_service.create_contact(
                session, tenant, {"name": f"X{i}", "primary_phone": f"+88017000020{i:02d}"}, UID
            )
        csv1, cursor = await contacts_service.export_page(session, tenant, limit=2)
        assert csv1.count("\n") >= 3 and cursor
        csv2, cursor2 = await contacts_service.export_page(session, tenant, limit=2, cursor=cursor)
        assert cursor2 is None  # 3 rows total → second chunk is last
        combined = csv1 + "\r\n" + csv2
        for name in ("X0", "X1", "X2"):
            assert name in combined
        data_rows = [
            line
            for line in combined.splitlines()
            if line and not line.startswith("﻿") and not line.startswith("name")
        ]
        assert len(data_rows) == 3
        await session.execute(
            text("DELETE FROM contacts WHERE tenant_id = :t"), {"t": tenant}
        )
        await session.execute(
            text("DELETE FROM user_memberships WHERE tenant_id = :t"), {"t": tenant}
        )
        await session.execute(
            text("DELETE FROM workspaces WHERE id = :t"), {"t": tenant}
        )

    async_app_engine(tenant, body)


def test_contact_in_caps_name_length():
    import pytest as _pytest

    from app.api.v1.contacts import ContactIn

    with _pytest.raises(ValueError):
        ContactIn(name="X" * 250, primary_phone="+8801700000999")


def test_dispatch_after_commit():
    import asyncio

    sent: list = []

    class FakeTask:
        def apply_async(self, kwargs):
            sent.append(kwargs)

    from app.core.config import get_settings
    from app.db.session import SessionLocal, reset_engines, schedule_dispatch

    get_settings.cache_clear()
    reset_engines()

    async def scenario():
        sent.clear()
        async with SessionLocal() as session:
            async with session.begin():
                schedule_dispatch(session, FakeTask(), {"job_id": "j1"})
                assert sent == []  # NOT dispatched before commit
        assert sent == [{"job_id": "j1"}]  # fired at commit

    asyncio.run(scenario())
    reset_engines()


# ---------------------------------------------------------------------------
# Wave A3: per-row-validity preview + on_duplicate choice (02_AppFlow §3 step 1)
# ---------------------------------------------------------------------------


def test_import_preview_endpoint_gate_and_forwarding(monkeypatch):
    async def fake_preview(session, tid, job_id, mapping, on_duplicate="skip"):
        return {
            "total_rows": 3,
            "valid": 1,
            "invalid": 2,
            "errors": [],
            "errors_truncated": False,
            "on_duplicate": on_duplicate,
        }

    monkeypatch.setattr(contacts_service, "preview_import", fake_preview)
    app = _build_app()
    client = _client_for("member", app)
    jid = uuid.uuid4()
    resp = client.post(
        f"/api/v1/imports/{jid}/preview",
        json={"mapping": {"name": "name"}, "on_duplicate": "error"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["on_duplicate"] == "error"  # policy echoed for the UI
    assert _client_for("viewer", app).post(
        f"/api/v1/imports/{jid}/preview", json={"mapping": {}}
    ).status_code == 403


def test_import_mapping_on_duplicate_param_forwarded(monkeypatch):
    seen: list = []

    async def fake_apply(session, tid, user_id, job_id, mapping, on_duplicate="skip"):
        seen.append(on_duplicate)
        return {"job_id": str(job_id), "status": "pending"}

    monkeypatch.setattr(contacts_service, "apply_import_mapping", fake_apply)
    app = _build_app()
    jid = uuid.uuid4()
    assert (
        _client_for("member", app)
        .post(f"/api/v1/imports/{jid}/mapping", json={"mapping": {}, "on_duplicate": "error"})
        .status_code
        == 200
    )
    assert seen == ["error"]
    # bad policy -> 422 envelope (Literal on the request model)
    resp = _client_for("member", app).post(
        f"/api/v1/imports/{jid}/mapping", json={"mapping": {}, "on_duplicate": "overwrite"}
    )
    assert resp.status_code == 422


def test_db_preview_and_error_policy_flow(pg_engines, crm_seeded, async_app_engine, monkeypatch):  # noqa: F811
    admin, app_engine = pg_engines
    job_id = uuid.uuid4()
    rows = [
        {"name": "Ok Guy", "phone": "+8801700000091"},
        {"name": "Dup Guy", "phone": "+8801700000091"},  # in-file duplicate
        {"name": "Bad Phone", "phone": "call-084"},
    ]
    mapping = {"name": "name", "phone": "primary_phone"}
    stored = {"columns": ["name", "phone"], "rows": rows}

    # dispatch is a worker concern — never wired in tests (no broker)
    monkeypatch.setattr(contacts_service, "schedule_dispatch", lambda *a, **kw: None)

    async def seed(session):
        from app.models.contacts import ImportJob

        session.add(
            ImportJob(
                id=job_id,
                tenant_id=uuid.UUID(TENANT_A),
                created_by=UID,
                entity="contact",
                status="mapping",
                total_rows=3,
                mapping=stored,
            )
        )

    async_app_engine(TENANT_A, seed)

    async def flow(session):
        validity = await contacts_service.preview_import(
            session, TID, job_id, mapping, on_duplicate="error"
        )
        assert validity["total_rows"] == 3
        assert (validity["valid"], validity["invalid"]) == (1, 2)
        assert validity["errors_truncated"] is False
        assert {e["error_code"] for e in validity["errors"]} == {
            "ERR_DUPLICATE_PHONE",
            "ERR_PHONE_INVALID",
        }
        job = await contacts_service.apply_import_mapping(
            session, TID, UID, job_id, mapping, on_duplicate="error"
        )
        assert job["status"] == "pending"
        assert job["mapping"]["on_duplicate"] == "error"
        assert "rows" not in job["mapping"]  # payloads dropped at apply

    async_app_engine(TENANT_A, flow)

    # worker step: on_duplicate=error counts the duplicate as FAILED, not skipped
    sync_maker = sessionmaker(bind=app_engine, expire_on_commit=False)
    with sync_maker() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(TID)))
            contacts_service.run_import(
                session, TID, job_id, rows, mapping, UID, on_duplicate="error"
            )

    with admin.connect() as conn:
        job = conn.execute(
            text(
                "SELECT imported_rows, skipped_rows, failed_rows FROM import_jobs WHERE id=:j"
            ),
            {"j": job_id},
        ).one()
        assert tuple(job) == (1, 0, 2)
        codes = {r[0] for r in conn.execute(
            text("SELECT error_code FROM import_row_errors WHERE import_job_id=:j"),
            {"j": job_id},
        )}
        assert codes == {"ERR_DUPLICATE_PHONE", "ERR_PHONE_INVALID"}
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 1


# ---------------------------------------------------------------------------
# Wave A3 fix round: merge = fill-blanks-only (controller ruling) + xlsx upload
# ---------------------------------------------------------------------------


def test_db_merge_fills_blanks_only(pg_engines, crm_seeded, async_app_engine):  # noqa: F811
    """The ruling: incoming non-null values fill ONLY fields empty/null on the
    matched contact; nothing non-null is ever overwritten. Merged rows appear
    in the row report (row number + MERGED_WITH_EXISTING + contact id +
    which fields were filled)."""
    admin, app_engine = pg_engines
    job_id = uuid.uuid4()
    existing_id = uuid.uuid4()

    async def seed(session):
        from app.models.contacts import Contact, ImportJob

        session.add(
            Contact(
                id=existing_id,
                tenant_id=uuid.UUID(TENANT_A),
                name="Existing Guy",
                primary_phone="+8801700000999",
                email=None,  # blank → filled
                address=None,  # blank → filled
                created_by=UID,
            )
        )
        session.add(
            ImportJob(
                id=job_id,
                tenant_id=uuid.UUID(TENANT_A),
                created_by=UID,
                entity="contact",
                status="pending",
                total_rows=1,
            )
        )

    async_app_engine(TENANT_A, seed)

    rows = [
        {
            "name": "Incoming Name",  # existing non-null → NEVER overwritten
            "phone": "+8801700000999",
            "email": "new@mail.test",
            "address": "Dhaka",
            "tags": "vip; retail",
        }
    ]
    mapping = {
        "name": "name",
        "phone": "primary_phone",
        "email": "email",
        "address": "address",
        "tags": "tags",
    }

    sync_maker = sessionmaker(bind=app_engine, expire_on_commit=False)
    with sync_maker() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(TID)))
            contacts_service.run_import(session, TID, job_id, rows, mapping, UID, "merge")

    with admin.connect() as conn:
        c = conn.execute(
            text(
                "SELECT name, email, address, tags FROM contacts WHERE id=:i"
            ),
            {"i": existing_id},
        ).one()
        assert c.name == "Existing Guy"  # no-overwrite path
        assert c.email == "new@mail.test"  # fill-blanks path
        assert c.address == "Dhaka"
        assert list(c.tags) == ["vip", "retail"]
        job = conn.execute(
            text("SELECT imported_rows, skipped_rows, failed_rows FROM import_jobs WHERE id=:j"),
            {"j": job_id},
        ).one()
        assert tuple(job) == (1, 0, 0)  # merged rows count as applied
        entry = conn.execute(
            text(
                "SELECT row_number, error_code, raw_value, column_name "
                "FROM import_row_errors WHERE import_job_id=:j"
            ),
            {"j": job_id},
        ).one()
        assert entry.row_number == 1
        assert entry.error_code == "MERGED_WITH_EXISTING"
        assert entry.raw_value == str(existing_id)  # "merged with existing contact <id>"
        assert set((entry.column_name or "").split(",")) == {"email", "address", "tags"}


def test_db_merge_in_file_duplicate_pair(pg_engines, crm_seeded, async_app_engine):  # noqa: F811
    """Two valid rows with the same phone under merge: the first creates the
    contact, the second fill-blanks merges into it — one contact, both rows
    accounted, row 2 carries the merge entry."""
    admin, app_engine = pg_engines
    job_id = uuid.uuid4()
    rows = [
        {"name": "First Guy", "phone": "+8801700000988", "email": "first@mail.test"},
        {"name": "Second Guy", "phone": "+8801700000988", "address": "Gazipur"},
    ]
    mapping = {"name": "name", "phone": "primary_phone", "email": "email", "address": "address"}

    async def seed(session):
        from app.models.contacts import ImportJob

        session.add(
            ImportJob(
                id=job_id,
                tenant_id=uuid.UUID(TENANT_A),
                created_by=UID,
                entity="contact",
                status="pending",
                total_rows=2,
            )
        )

    async_app_engine(TENANT_A, seed)

    sync_maker = sessionmaker(bind=app_engine, expire_on_commit=False)
    with sync_maker() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(TID)))
            contacts_service.run_import(session, TID, job_id, rows, mapping, UID, "merge")

    with admin.connect() as conn:
        contacts = conn.execute(
            text("SELECT name, email, address FROM contacts ORDER BY created_at, id")
        ).fetchall()
        assert len(contacts) == 1
        assert contacts[0].name == "First Guy"  # first row's non-null survives
        assert contacts[0].email == "first@mail.test"
        assert contacts[0].address == "Gazipur"  # filled from row 2
        job = conn.execute(
            text("SELECT imported_rows, skipped_rows, failed_rows FROM import_jobs WHERE id=:j"),
            {"j": job_id},
        ).one()
        assert tuple(job) == (2, 0, 0)  # 0 silent losses: both rows applied
        entry = conn.execute(
            text(
                "SELECT row_number, error_code, raw_value, column_name "
                "FROM import_row_errors WHERE import_job_id=:j"
            ),
            {"j": job_id},
        ).one()
        assert (entry.row_number, entry.error_code) == (2, "MERGED_WITH_EXISTING")
        assert entry.column_name == "address"
        assert conn.execute(
            text("SELECT id FROM contacts WHERE primary_phone=:p"), {"p": "+8801700000988"}
        ).scalar() == uuid.UUID(entry.raw_value)


def test_db_xlsx_upload_round_trip(pg_engines, crm_seeded, async_app_engine, monkeypatch):  # noqa: F811
    """Uploading the xlsx the template ships parses to the SAME job payload
    as the equivalent CSV (controller fix item 2: template is .xlsx, so
    upload must read .xlsx)."""
    from tests.test_contacts_import import _xlsx

    monkeypatch.setattr(contacts_service, "schedule_dispatch", lambda *a, **kw: None)

    async def upload(session, data, mapping):
        return await contacts_service.create_import(
            session, TID, UID, "upload.import", data, "contact", mapping
        )

    async def body(session):
        xlsx = _xlsx(["name", "phone"], [["X Guy", "+8801700000955"]])
        csv_bytes = b"name,phone\nX Guy,+8801700000955\n"
        from_xlsx = await upload(session, xlsx, {"name": "name", "phone": "primary_phone"})
        from_csv = await upload(session, csv_bytes, {"name": "name", "phone": "primary_phone"})
        assert from_xlsx["columns"] == from_csv["columns"] == ["name", "phone"]
        assert from_xlsx["preview"] == from_csv["preview"] == [
            {"name": "X Guy", "phone": "+8801700000955"}
        ]
        assert from_xlsx["validity"]["total_rows"] == from_csv["validity"]["total_rows"] == 1
        assert from_xlsx["validity"]["valid"] == from_csv["validity"]["valid"] == 1
        assert from_xlsx["status"] == from_csv["status"] == "pending"  # mapping given → dispatch

    async_app_engine(TENANT_A, body)
