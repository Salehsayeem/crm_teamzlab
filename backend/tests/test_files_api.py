"""P2.13 files API contract — POST /files/upload (raw body + query params,
R-A12: multipart needs python-multipart which is forbidden) and
GET /files/{id}/download-url. Tenant via tenant_session, uploader from the
JWT sub, storage injected (InMemoryStorage). Router mounted on a local app
(test_whatsapp_api pattern) — NOT wired into app.main (controller mounts)."""

import os
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-4222-8222-2222-222222222222"
OWNER = "33333333-3333-4333-8333-333333333333"
VIEWER = "44444444-4444-4444-8444-444444444444"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
MAX = 10_485_760


@pytest.fixture()
def files_api(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()

    with admin.begin() as conn:
        conn.execute(text("INSERT INTO workspaces (id, name) VALUES (:a, 'A')"), {"a": TENANT_A})
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:o, '+8801700000055'), "
                "(:v, '+8801700000066')"
            ),
            {"o": OWNER, "v": VIEWER},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES "
                "(:a, :o, 'owner'), (:a, :v, 'viewer')"
            ),
            {"a": TENANT_A, "o": OWNER, "v": VIEWER},
        )

    from app.core.responses import install_exception_handlers
    from app.core.tenant import TenantClaims
    from app.services import files_service

    state: dict[str, object] = {"claims": (OWNER, TENANT_A, "owner")}

    def fake_claims() -> TenantClaims:
        sub, tid, role = state["claims"]  # type: ignore[misc]
        return TenantClaims(sub=uuid.UUID(str(sub)), tid=uuid.UUID(str(tid)), role=str(role))

    mem = files_service.InMemoryStorage(bucket="t")

    # override the dependency object the ROUTER captured (R-J11): app.main
    # may have imported this router before the deals fixture reloaded
    # app.core.tenant, so tenant_mod.get_claims can be a different object
    from app.api.v1 import files as files_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(files_mod.router, prefix="/api/v1")
    app.dependency_overrides[files_mod.get_claims] = fake_claims
    app.dependency_overrides[files_service.get_storage] = lambda: mem
    with TestClient(app) as client:
        client.headers["Authorization"] = "Bearer fake"  # satisfy get_claims contract shape
        yield client, mem, state

    app.dependency_overrides.clear()
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM files"))
        conn.execute(text("DELETE FROM user_memberships"))
        conn.execute(text("DELETE FROM users"))
        conn.execute(text("DELETE FROM workspaces"))
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


def test_upload_roundtrip_and_envelope(files_api):  # noqa: F811
    client, mem, _state = files_api
    resp = client.post(
        "/api/v1/files/upload?kind=receipt&filename=receipt.png",
        content=PNG,
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["kind"] == "receipt"
    assert data["mime"] == "image/png"
    assert data["size_bytes"] == len(PNG)
    assert data["uploader_id"] == OWNER
    assert uuid.UUID(data["id"])
    # bytes actually stored under a tenant-scoped key, private bucket
    ((key, (body, ctype)),) = mem.objects.items()
    assert key.startswith(f"{TENANT_A}/")
    assert body == PNG and ctype == "image/png"


def test_download_url_contract(files_api):  # noqa: F811
    client, _mem, _state = files_api
    created = client.post(
        "/api/v1/files/upload?kind=attachment&filename=a.png", content=PNG
    ).json()["data"]
    resp = client.get(f"/api/v1/files/{created['id']}/download-url")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["file_id"] == created["id"]
    assert data["url"].startswith("inmemory://t/")
    assert uuid.UUID(data["file_id"])


def test_download_url_ttl_clamped_to_15min(files_api):  # noqa: F811
    from datetime import UTC, datetime, timedelta

    client, _mem, _state = files_api
    created = client.post(
        "/api/v1/files/upload?kind=attachment&filename=a.png", content=PNG
    ).json()["data"]
    before = datetime.now(UTC)
    resp = client.get(f"/api/v1/files/{created['id']}/download-url?ttl_s=999999")
    exp = datetime.fromisoformat(resp.json()["data"]["expires_at"])
    # 1s slack: `before` predates the request that stamps the expiry
    assert timedelta(0) < exp - before <= timedelta(seconds=901)


def test_download_url_unknown_id_404(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.get(f"/api/v1/files/{uuid.uuid4()}/download-url")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_download_url_cross_tenant_404(files_api, pg_engines):  # noqa: F811
    """CI-blocking leak class: tenant A asks for tenant B's file id."""
    client, _mem, _state = files_api
    admin, _app = pg_engines
    foreign = str(uuid.uuid4())
    with admin.begin() as conn:
        conn.execute(text("INSERT INTO workspaces (id, name) VALUES (:b, 'B')"), {"b": TENANT_B})
        conn.execute(
            text(
                "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, size_bytes, "
                "storage_key) VALUES (:f, :b, :o, 'attachment', 'image/png', 1, 'b/k')"
            ),
            {"f": foreign, "b": TENANT_B, "o": OWNER},
        )
    resp = client.get(f"/api/v1/files/{foreign}/download-url")
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM files WHERE id = :f"), {"f": foreign})
        conn.execute(text("DELETE FROM workspaces WHERE id = :b"), {"b": TENANT_B})
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_upload_viewer_forbidden(files_api):  # noqa: F811
    client, _mem, state = files_api
    state["claims"] = (VIEWER, TENANT_A, "viewer")
    resp = client.post("/api/v1/files/upload?kind=attachment&filename=a.png", content=PNG)
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_download_url_viewer_allowed(files_api):  # noqa: F811
    client, _mem, state = files_api
    created = client.post(  # owner uploads
        "/api/v1/files/upload?kind=attachment&filename=a.png", content=PNG
    ).json()["data"]
    state["claims"] = (VIEWER, TENANT_A, "viewer")  # viewer reads it back
    resp = client.get(f"/api/v1/files/{created['id']}/download-url")
    assert resp.status_code == 200


def test_upload_bad_mime_415(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.post(
        "/api/v1/files/upload?kind=attachment&filename=notes.csv",
        content=b"name,phone\na,b",
    )
    assert resp.status_code == 415
    assert resp.json()["error"]["code"] == "ERR_MIME"


def test_upload_empty_400(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.post("/api/v1/files/upload?kind=attachment&filename=a.png", content=b"")
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_EMPTY"


def test_upload_oversize_413(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.post(
        "/api/v1/files/upload?kind=attachment&filename=big.png",
        content=PNG + b"\x00" * (MAX - len(PNG) + 1),
    )
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "ERR_TOO_LARGE"


def test_upload_unknown_kind_422(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.post("/api/v1/files/upload?kind=gossip&filename=a.png", content=PNG)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_upload_missing_filename_422(files_api):  # noqa: F811
    client, _mem, _state = files_api
    resp = client.post("/api/v1/files/upload?kind=attachment", content=PNG)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"
