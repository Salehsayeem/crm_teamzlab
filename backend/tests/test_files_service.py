"""P2.13 files service — MIME sniff allowlist (R-I1), 10MB cap, Storage
signed-URL contract, RLS tenant isolation (04_TRD §4.5).

Locked rules: private bucket, presigned URLs expire in ≤15 min (900s),
10MB = 10_485_760 bytes hard cap enforced in code AND by the DB CHECK.
Sniffing is stdlib magic-bytes + extension disambiguation for the PK
family (python-magic is unavailable — task ruling)."""

import asyncio
import os
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import BigInteger, CheckConstraint, text
from sqlalchemy.exc import ProgrammingError

from app.core.responses import ApiError
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 16
PDF = b"%PDF-1.7\n" + b"\x00" * 16
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"\x00" * 16
XLSX = b"PK\x03\x04" + b"\x00" * 16
MAX = 10_485_760

# --- MIME sniff: R-I1 allowlist (content decides; extension only breaks
# PK-family ties: zip/docx/pptx share PK\x03\x04 with xlsx) ---

SNIFF_OK_CASES = [
    (PDF, "a.pdf", "application/pdf"),
    (PNG, "shot.png", "image/png"),
    (JPG, "shot.jpg", "image/jpeg"),
    (JPG, "shot.jpeg", "image/jpeg"),
    (WEBP, "pic.webp", "image/webp"),
    (XLSX, "book.xlsx", XLSX_MIME),
    # content wins over a lying extension
    (PNG, "renamed.txt", "image/png"),
]


@pytest.mark.parametrize(("data", "filename", "expected"), SNIFF_OK_CASES)
def test_sniff_accepts_allowlisted_magic(data: bytes, filename: str, expected: str) -> None:
    from app.services.files_service import sniff_mime

    assert sniff_mime(data, filename) == expected


SNIFF_REJECT_CASES = [
    ("plain text", b"contact,name\n1,2", "r.csv"),
    ("PK without xlsx extension", XLSX, "doc.docx"),
    ("PK with no extension", XLSX, ""),
    ("pdf magic not at offset 0", b"garbage%PDF-1.4", "evil.pdf"),
    ("RIFF but not WEBP", b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 16, "a.wav"),
    ("empty", b"", "x.png"),
    ("png magic truncated", b"\x89PNG", "x.png"),
]


@pytest.mark.parametrize(("name", "data", "filename"), SNIFF_REJECT_CASES)
def test_sniff_rejects_everything_else(name: str, data: bytes, filename: str) -> None:
    from app.services.files_service import sniff_mime

    with pytest.raises(ApiError) as excinfo:
        sniff_mime(data, filename)
    assert excinfo.value.code == "ERR_MIME"
    assert excinfo.value.status == 415
    assert name


# --- role gates (dues R-D1 precedent: service-level gates, permissions.py
# has no files actions and is outside this task's allowed files) ---

FILE_ROLE_CASES = [
    # (role, can_upload, can_read) — viewer is read-only, member may upload
    ("owner", True, True),
    ("admin", True, True),
    ("member", True, True),
    ("viewer", False, True),
    ("ghost", False, False),
]


@pytest.mark.parametrize(("role", "upload", "read"), FILE_ROLE_CASES)
def test_files_role_gates(role: str, upload: bool, read: bool) -> None:
    from app.services.files_service import can_read_files, can_upload_files

    assert can_upload_files(role) is upload
    assert can_read_files(role) is read


# --- model spec (local mirror of 05_Schema §2 files) ---


def _files_table() -> object:
    import app.models.files  # noqa: F401 — registers the table
    from app.db.base import Base

    return Base.metadata.tables["files"]


def test_files_model_spec():
    files = _files_table()
    cols = {c.name for c in files.columns}
    assert {
        "id",
        "tenant_id",
        "uploader_id",
        "kind",
        "mime",
        "size_bytes",
        "storage_key",
        "created_at",
    } == cols
    assert "updated_at" not in cols and "deleted_at" not in cols
    assert isinstance(files.columns["size_bytes"].type, BigInteger)
    assert files.columns["tenant_id"].nullable is False
    assert files.columns["uploader_id"].nullable is False
    assert files.columns["storage_key"].nullable is False


def test_files_check_constraints():
    files = _files_table()
    checks = [str(c.sqltext) for c in files.constraints if isinstance(c, CheckConstraint)]
    assert any(all(k in s for k in ("receipt", "attachment", "import")) for s in checks)
    assert any("10485760" in s for s in checks)


def test_files_registered_in_tenant_tables():
    from app.db.rls import TENANT_TABLES

    assert "files" in TENANT_TABLES


def test_migration_spec():
    src = (Path(__file__).parents[1] / "alembic" / "versions" / "0012_files_table.py").read_text(
        encoding="utf-8"
    )
    assert 'revision: str = "0012"' in src
    assert 'down_revision: str | None = "0010"' in src
    assert "DRAFT: controller re-chains" in src
    assert 'add_tenant_policy("files")' in src
    # 10MB CHECK mirrors the model (04_TRD §4.5)
    assert "10485760" in src
    # deferred FKs land now that files exists (contacts/dues/0010 left them off)
    assert "receipt_file_id" in src
    assert "error_report_file_id" in src
    assert "media_file_id" in src


# --- Storage protocol: signed-URL contract (URL + expiry ≤ 15 min) ---


def _utcnow() -> datetime:
    return datetime.now(UTC)


def test_inmemory_roundtrip_and_expiry_contract():
    from app.services.files_service import InMemoryStorage

    storage = InMemoryStorage(bucket="test-bucket")
    key = f"{uuid.uuid4()}/{uuid.uuid4()}"
    storage.save(key, PNG, "image/png")

    before = _utcnow()
    put = storage.presign_put(key, "image/png", 900)
    get = storage.presign_get(key, 900)
    after = _utcnow()

    for signed in (put, get):
        assert key in signed.url
        delta = signed.expires_at - before
        assert timedelta(0) < delta <= timedelta(seconds=901), delta
        assert signed.expires_at <= after + timedelta(seconds=900)

    assert storage.load(key) == (PNG, "image/png")


def test_inmemory_isolated_per_instance():
    from app.services.files_service import InMemoryStorage

    a, b = InMemoryStorage(bucket="a"), InMemoryStorage(bucket="b")
    a.save("k", PNG, "image/png")
    assert b.load("k") is None


def _fake_s3_client() -> object:
    from botocore.exceptions import ClientError

    class FakeS3:
        def __init__(self) -> None:
            self.calls: list[tuple] = []
            self.url = "https://s3.fake/bucket/key?X-Amz-Signature=abc"

        def head_bucket(self, Bucket: str) -> None:
            raise ClientError({"Error": {"Code": "404"}}, "HeadBucket")

        def create_bucket(self, Bucket: str) -> None:
            self.calls.append(("create_bucket", Bucket))

        def put_object(self, **kwargs: object) -> None:
            self.calls.append(("put_object", kwargs))

        def generate_presigned_url(self, method: str, Params: dict, ExpiresIn: int) -> str:
            self.calls.append((method, Params, ExpiresIn))
            return self.url

    return FakeS3()


def test_minio_storage_put_and_presign_contract():
    from app.services.files_service import MinioStorage

    fake = _fake_s3_client()
    storage = MinioStorage(fake, bucket="bikri-files")
    key = f"{uuid.uuid4()}/k"

    storage.save(key, PNG, "image/png")
    before = _utcnow()
    signed = storage.presign_get(key, 900)
    put_url = storage.presign_put(key, "image/png", 900)

    ops = [c[0] for c in fake.calls]
    assert ops.count("create_bucket") == 1  # bucket ensured lazily, once
    put_call = next(c for c in fake.calls if c[0] == "put_object")
    assert put_call[1]["Bucket"] == "bikri-files"
    assert put_call[1]["Key"] == key
    assert put_call[1]["ContentType"] == "image/png"
    assert ("get_object", {"Bucket": "bikri-files", "Key": key}, 900) in fake.calls
    assert signed.url == fake.url
    assert put_url.url == fake.url
    for s in (signed, put_url):
        assert timedelta(0) < s.expires_at - before <= timedelta(seconds=900)


def test_storage_singleton_defaults_to_inmemory_without_credentials(monkeypatch):
    import app.services.files_service as fs
    from app.core.config import get_settings

    monkeypatch.delenv("FILES_ACCESS_KEY", raising=False)
    monkeypatch.setattr(fs, "_storage", None)
    get_settings.cache_clear()
    try:
        assert isinstance(fs.get_storage(), fs.InMemoryStorage)
    finally:
        get_settings.cache_clear()


def test_storage_singleton_minio_when_credentials_set(monkeypatch):
    import app.services.files_service as fs
    from app.core.config import get_settings

    monkeypatch.setenv("FILES_ACCESS_KEY", "minio-admin")
    monkeypatch.setenv("FILES_SECRET_KEY", "minio-admin")
    monkeypatch.setattr(fs, "_storage", None)
    get_settings.cache_clear()
    try:
        assert isinstance(fs.get_storage(), fs.MinioStorage)
    finally:
        monkeypatch.delenv("FILES_ACCESS_KEY", raising=False)
        monkeypatch.delenv("FILES_SECRET_KEY", raising=False)
        monkeypatch.setattr(fs, "_storage", None)
        get_settings.cache_clear()


# --- upload guards (pure path: session is never touched before a guard fires) ---


class _StubSession:
    """Emulates the one server behavior upload() depends on: the DB stamps
    created_at at flush (PG RETURNING fetches it on the real engine)."""

    def __init__(self) -> None:
        self.added: list[object] = []
        self.flushed = False

    def add(self, obj: object) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        self.flushed = True
        for obj in self.added:
            if getattr(obj, "created_at", None) is None:
                obj.created_at = datetime.now(UTC)


class _StubRepo:
    tenant_id = uuid.UUID("11111111-1111-4111-8111-111111111111")

    def __init__(self) -> None:
        from app.services.files_service import InMemoryStorage

        self.storage = InMemoryStorage(bucket="t")


def _upload(data: bytes, filename: str, kind: str = "attachment"):
    from app.services.files_service import upload

    repo = _StubRepo()
    session = _StubSession()
    res = asyncio.run(
        upload(
            session,
            repo,
            repo.storage,
            uuid.uuid4(),
            kind=kind,
            data=data,
            filename=filename,
        )
    )
    return res, session, repo


def test_upload_persists_metadata_and_stores_bytes():
    res, session, repo = _upload(PNG, "shot.png", "receipt")
    assert res["kind"] == "receipt"
    assert res["mime"] == "image/png"
    assert res["size_bytes"] == len(PNG)
    key = session.added[0].storage_key  # type: ignore[attr-defined]
    assert key.startswith(f"{repo.tenant_id}/")  # tenant-scoped, no user input
    assert session.flushed
    saved = repo.storage.load(key)
    assert saved == (PNG, "image/png")


def test_upload_rejects_empty():
    with pytest.raises(ApiError) as excinfo:
        _upload(b"", "x.png")
    assert excinfo.value.code == "ERR_EMPTY"
    assert excinfo.value.status == 400


def test_upload_rejects_oversize():
    data = PNG + b"\x00" * (MAX - len(PNG) + 1)  # one byte over the cap
    with pytest.raises(ApiError) as excinfo:
        _upload(data, "big.png")
    assert excinfo.value.code == "ERR_TOO_LARGE"
    assert excinfo.value.status == 413


def test_upload_accepts_exact_cap_boundary():
    data = PNG + b"\x00" * (MAX - len(PNG))  # exactly 10_485_760
    res, _session, _repo = _upload(data, "edge.png")
    assert res["size_bytes"] == MAX


def test_upload_rejects_bad_mime():
    with pytest.raises(ApiError) as excinfo:
        _upload(b"plain,text", "x.csv")
    assert excinfo.value.code == "ERR_MIME"


def test_upload_rejects_unknown_kind():
    with pytest.raises(ApiError) as excinfo:
        _upload(PNG, "x.png", kind="gossip")
    assert excinfo.value.code == "ERR_VALIDATION"


# --- DB-bound: persistence, signed URLs, FKs, RLS leak (CI-blocking class) ---


TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-4222-8222-2222-222222222222"
USER = "33333333-3333-4333-8333-333333333333"


@pytest.fixture()
def files_seed(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'FilesT')"), {"a": TENANT_A}
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801700000077')"), {"u": USER}
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES (:a, :u, 'owner')"
            ),
            {"a": TENANT_A, "u": USER},
        )
    yield
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM files"))
        conn.execute(text("DELETE FROM user_memberships"))
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": USER})
        conn.execute(text("DELETE FROM workspaces WHERE id = :a"), {"a": TENANT_A})


def _service_upload(pg_engines, data: bytes, filename: str, kind: str) -> dict:  # noqa: F811
    _admin, app_engine = pg_engines
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.db.session import SessionLocal, reset_engines

    reset_engines()
    from app.db.repository import TenantRepository
    from app.services import files_service

    storage = files_service.InMemoryStorage(bucket="t")

    async def scenario() -> dict:
        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                return await files_service.upload(
                    session,
                    repo,
                    storage,
                    uuid.UUID(USER),
                    kind=kind,
                    data=data,
                    filename=filename,
                )

    try:
        return asyncio.run(scenario())
    finally:
        os.environ.pop("APP_DATABASE_URL", None)
        reset_engines()


def test_upload_service_persists_row_on_real_db(pg_engines, files_seed):  # noqa: F811
    admin, _app = pg_engines
    res = _service_upload(pg_engines, PNG, "shot.png", "attachment")
    with admin.begin() as conn:
        row = (
            conn.execute(
                text(
                    "SELECT tenant_id::text, uploader_id::text, kind, mime, size_bytes, "
                    "storage_key, created_at FROM files WHERE id = :i"
                ),
                {"i": res["id"]},
            )
            .mappings()
            .one()
        )
    assert row["tenant_id"] == TENANT_A
    assert row["uploader_id"] == USER
    assert row["kind"] == "attachment"
    assert row["mime"] == "image/png"
    assert row["size_bytes"] == len(PNG)
    assert row["storage_key"].startswith(f"{TENANT_A}/")


def test_download_url_contract_and_clamp(pg_engines, files_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.db.session import SessionLocal, reset_engines

    reset_engines()
    from app.db.repository import TenantRepository
    from app.services import files_service

    storage = files_service.InMemoryStorage(bucket="t")

    async def scenario() -> tuple[dict, dict]:
        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                meta = await files_service.upload(
                    session,
                    repo,
                    storage,
                    uuid.UUID(USER),
                    kind="attachment",
                    data=PNG,
                    filename="shot.png",
                )
                signed = await files_service.download_url(
                    session, repo, storage, uuid.UUID(meta["id"])
                )
                clamped = await files_service.download_url(
                    session, repo, storage, uuid.UUID(meta["id"]), ttl_s=999_999
                )
                return signed, clamped

    try:
        signed, clamped = asyncio.run(scenario())
    finally:
        os.environ.pop("APP_DATABASE_URL", None)
        reset_engines()

    before = _utcnow()
    for s in (signed, clamped):
        assert s["url"].startswith("inmemory://t/")
        exp = datetime.fromisoformat(s["expires_at"])
        assert timedelta(0) < exp - before <= timedelta(seconds=900)


def test_download_url_cross_tenant_is_404(pg_engines, files_seed):  # noqa: F811
    """Tenant isolation at the service boundary: another tenant's file id
    resolves to nothing (RLS + explicit tenant filter agree)."""
    admin, _app = pg_engines
    foreign = str(uuid.uuid4())
    with admin.begin() as conn:  # tenant B row, seeded bypassing RLS
        conn.execute(text("INSERT INTO workspaces (id, name) VALUES (:b, 'B')"), {"b": TENANT_B})
        conn.execute(
            text(
                "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, size_bytes, "
                "storage_key) VALUES (:f, :b, :u, 'attachment', 'image/png', 1, 'b/k')"
            ),
            {"f": foreign, "b": TENANT_B, "u": USER},
        )
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.db.session import SessionLocal, reset_engines

    reset_engines()
    from app.db.repository import TenantRepository
    from app.services import files_service

    async def scenario() -> None:
        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                await files_service.download_url(
                    session, repo, files_service.InMemoryStorage(bucket="t"), uuid.UUID(foreign)
                )

    try:
        with pytest.raises(ApiError) as excinfo:
            asyncio.run(scenario())
    finally:
        os.environ.pop("APP_DATABASE_URL", None)
        reset_engines()
        with admin.begin() as conn:
            conn.execute(text("DELETE FROM files WHERE id = :f"), {"f": foreign})
            conn.execute(text("DELETE FROM workspaces WHERE id = :b"), {"b": TENANT_B})
    assert excinfo.value.code == "ERR_NOT_FOUND"
    assert excinfo.value.status == 404


def test_files_rls_no_tenant_guc_zero_rows(pg_engines, files_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM files")).scalar() == 0


def test_files_rls_other_tenant_sees_zero_rows(pg_engines, files_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_B}'"))
            assert conn.execute(text("SELECT count(*) FROM files")).scalar() == 0


def test_files_rls_cross_tenant_insert_violates_policy(pg_engines, files_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            with pytest.raises(ProgrammingError):
                conn.execute(
                    text(
                        "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, "
                        "size_bytes, storage_key) VALUES "
                        "(:f, :b, :u, 'attachment', 'image/png', 1, 'k')"
                    ),
                    {"f": str(uuid.uuid4()), "b": TENANT_B, "u": USER},
                )


def test_files_db_check_enforces_cap(pg_engines, files_seed):  # noqa: F811
    """The DB CHECK is the backstop: a 10_485_761-byte row cannot be inserted
    even if application code is bypassed (05_Schema §2)."""
    from sqlalchemy.exc import IntegrityError

    admin, _app = pg_engines
    with admin.begin() as conn:
        with pytest.raises(IntegrityError):
            conn.execute(
                text(
                    "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, "
                    "size_bytes, storage_key) VALUES "
                    "(:f, :a, :u, 'attachment', 'image/png', :s, 'k')"
                ),
                {
                    "f": str(uuid.uuid4()),
                    "a": TENANT_A,
                    "u": USER,
                    "s": MAX + 1,
                },
            )


def test_files_db_check_enforces_kind(pg_engines, files_seed):  # noqa: F811
    from sqlalchemy.exc import IntegrityError

    admin, _app = pg_engines
    with admin.begin() as conn:
        with pytest.raises(IntegrityError):
            conn.execute(
                text(
                    "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, "
                    "size_bytes, storage_key) VALUES "
                    "(:f, :a, :u, 'gossip', 'image/png', 1, 'k')"
                ),
                {"f": str(uuid.uuid4()), "a": TENANT_A, "u": USER},
            )


def test_deferred_file_fks_landed(pg_engines, files_seed):  # noqa: F811
    """contacts (error_report_file_id), dues (receipt_file_id) and messages
    (media_file_id) shipped FK-less pending P2.13 — 0012 completes them."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        names = {
            r[0]
            for r in conn.execute(
                text(
                    "SELECT constraint_name FROM information_schema.table_constraints "
                    "WHERE constraint_type = 'FOREIGN KEY' AND table_name IN "
                    "('payments', 'import_jobs', 'messages')"
                )
            ).fetchall()
        }
    assert "fk_payments_receipt_file_id_files" in names
    assert "fk_import_jobs_error_report_file_id_files" in names
    assert "fk_messages_media_file_id_files" in names
