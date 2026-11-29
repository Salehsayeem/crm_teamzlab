"""Files upload/download (04_TRD §4.5): MIME sniff allowlist (R-I1), 10MB
cap, private bucket, signed URLs ≤15 min.

Storage is a Protocol — InMemoryStorage for tests/dev, MinioStorage via
boto3 for real (TRD §1.1 wave-3 ruling R-P20; MinIO not running locally, so
round-trips are verified against a fake S3 client in tests until compose
runs). Role gates are service-level (dues R-D1 precedent: permissions.py
has no files actions)."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from botocore.exceptions import ClientError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.responses import ApiError
from app.db.repository import TenantRepository
from app.models.files import File

MAX_UPLOAD_BYTES = 10_485_760  # 10MB — the DB CHECK mirrors this
MAX_SIGNED_TTL_S = 900  # signed URLs expire in ≤15 min (04_TRD §4.5)
KINDS = ("receipt", "attachment", "import")
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# R-I1 allowlist: magic bytes decide; the filename only breaks PK-family
# ties (zip/docx/pptx share the PK\x03\x04 header with xlsx)
_MAGIC: tuple[tuple[bytes, str], ...] = (
    (b"%PDF", "application/pdf"),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"PK\x03\x04", XLSX_MIME),
)


def sniff_mime(data: bytes, filename: str) -> str:
    for prefix, mime in _MAGIC:
        if data.startswith(prefix):
            if mime == XLSX_MIME and not filename.lower().endswith(".xlsx"):
                break  # PK header without .xlsx → docx/zip/… — not allowlisted
            return mime
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    raise ApiError("ERR_MIME", "unsupported file type", 415)


@dataclass(frozen=True)
class SignedUrl:
    url: str
    expires_at: datetime


class Storage(Protocol):
    """The signed-URL contract: bytes go in via save; they come out only
    through presigned URLs that expire (URL + expiry, never open access)."""

    def save(self, key: str, data: bytes, content_type: str) -> None: ...

    def presign_put(self, key: str, content_type: str, expires_s: int) -> SignedUrl: ...

    def presign_get(self, key: str, expires_s: int) -> SignedUrl: ...


class InMemoryStorage:
    """Tests/dev: bytes in a dict; presigned URLs are fake but carry the same
    (url, expires_at) contract as MinIO."""

    def __init__(self, bucket: str = "bikri-files") -> None:
        self.bucket = bucket
        self.objects: dict[str, tuple[bytes, str]] = {}

    def save(self, key: str, data: bytes, content_type: str) -> None:
        self.objects[key] = (data, content_type)

    def load(self, key: str) -> tuple[bytes, str] | None:
        return self.objects.get(key)

    def _signed(self, key: str, expires_s: int) -> SignedUrl:
        expires_at = datetime.now(UTC) + timedelta(seconds=expires_s)
        url = f"inmemory://{self.bucket}/{key}?expires={int(expires_at.timestamp())}"
        return SignedUrl(url=url, expires_at=expires_at)

    def presign_put(self, key: str, content_type: str, expires_s: int) -> SignedUrl:
        return self._signed(key, expires_s)

    def presign_get(self, key: str, expires_s: int) -> SignedUrl:
        return self._signed(key, expires_s)


class MinioStorage:
    """Real MinIO/S3 client (boto3). Bucket is created lazily on first save."""

    def __init__(self, client: Any, bucket: str) -> None:
        self._client = client
        self._bucket = bucket
        self._bucket_ready = False

    @classmethod
    def from_settings(cls) -> "MinioStorage":
        import boto3

        s = get_settings()
        return cls(
            boto3.client(
                "s3",
                endpoint_url=s.files_endpoint,
                aws_access_key_id=s.files_access_key,
                aws_secret_access_key=s.files_secret_key,
            ),
            s.files_bucket,
        )

    def _ensure_bucket(self) -> None:
        if self._bucket_ready:
            return
        try:
            self._client.head_bucket(Bucket=self._bucket)
        except ClientError:
            self._client.create_bucket(Bucket=self._bucket)
        self._bucket_ready = True

    def save(self, key: str, data: bytes, content_type: str) -> None:
        self._ensure_bucket()
        self._client.put_object(Bucket=self._bucket, Key=key, Body=data, ContentType=content_type)

    def _signed(self, method: str, params: dict[str, Any], expires_s: int) -> SignedUrl:
        url = self._client.generate_presigned_url(method, Params=params, ExpiresIn=expires_s)
        return SignedUrl(url=url, expires_at=datetime.now(UTC) + timedelta(seconds=expires_s))

    def presign_put(self, key: str, content_type: str, expires_s: int) -> SignedUrl:
        return self._signed(
            "put_object",
            {"Bucket": self._bucket, "Key": key, "ContentType": content_type},
            expires_s,
        )

    def presign_get(self, key: str, expires_s: int) -> SignedUrl:
        return self._signed("get_object", {"Bucket": self._bucket, "Key": key}, expires_s)


_storage: Storage | None = None


def get_storage() -> Storage:
    """Dependency: MinIO when credentials are configured, else in-memory.
    Tests override via set_storage / dependency_overrides."""
    global _storage
    if _storage is None:
        s = get_settings()
        if s.files_access_key:
            _storage = MinioStorage.from_settings()
        else:
            _storage = InMemoryStorage(s.files_bucket)
    return _storage


def set_storage(storage: Storage | None) -> None:
    global _storage
    _storage = storage


def can_upload_files(role: str) -> bool:
    return role in ("owner", "admin", "member")


def can_read_files(role: str) -> bool:
    return role in ("owner", "admin", "member", "viewer")


def _file_data(file: File) -> dict[str, Any]:
    return {
        "id": str(file.id),
        "kind": file.kind,
        "mime": file.mime,
        "size_bytes": file.size_bytes,
        "uploader_id": str(file.uploader_id),
        "created_at": file.created_at.isoformat(),
    }


async def upload(
    session: AsyncSession,
    repo: TenantRepository,
    storage: Storage,
    uploader_id: uuid.UUID,
    *,
    kind: str,
    data: bytes,
    filename: str,
) -> dict[str, Any]:
    if kind not in KINDS:
        raise ApiError("ERR_VALIDATION", "invalid kind", 400)
    if not data:
        raise ApiError("ERR_EMPTY", "empty upload", 400)
    if len(data) > MAX_UPLOAD_BYTES:
        raise ApiError("ERR_TOO_LARGE", "file exceeds the 10MB cap", 413)
    mime = sniff_mime(data, filename)
    # key is server-generated (tenant uuid / random uuid) — no client input
    key = f"{repo.tenant_id}/{uuid.uuid4()}"
    storage.save(key, data, mime)
    file = File(
        tenant_id=repo.tenant_id,
        uploader_id=uploader_id,
        kind=kind,
        mime=mime,
        size_bytes=len(data),
        storage_key=key,
    )
    session.add(file)
    await session.flush()
    return _file_data(file)


async def download_url(
    session: AsyncSession,
    repo: TenantRepository,
    storage: Storage,
    file_id: uuid.UUID,
    *,
    ttl_s: int = MAX_SIGNED_TTL_S,
) -> dict[str, Any]:
    stmt = repo.tenant_filter(File, select(File).where(File.id == file_id))
    file = (await session.execute(stmt)).scalar_one_or_none()
    if file is None:
        raise ApiError("ERR_NOT_FOUND", "file not found", 404)
    signed = storage.presign_get(file.storage_key, min(max(1, ttl_s), MAX_SIGNED_TTL_S))
    return {
        "file_id": str(file.id),
        "url": signed.url,
        "expires_at": signed.expires_at.isoformat(),
    }
