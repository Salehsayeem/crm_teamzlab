from functools import lru_cache
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @model_validator(mode="after")
    def _default_app_database_url(self) -> "Settings":
        # runtime app-role connection defaults to the migration URL (P1.2 roles)
        if not self.app_database_url:
            self.app_database_url = self.database_url
        return self

    @model_validator(mode="after")
    def _require_jwt_secret(self) -> "Settings":
        # secrets env-only (hard rule 10); tests set JWT_SECRET in conftest
        if not self.jwt_secret:
            raise ValueError("JWT_SECRET must be set (env)")
        return self

    env: str = "local"
    database_url: str = "postgresql+psycopg://bikri:bikri@localhost:5432/bikri"
    app_database_url: str = ""
    jwt_secret: str = ""
    jwt_alg: str = "HS256"
    access_ttl_minutes: int = 15
    refresh_ttl_days: int = 30
    otp_ttl_minutes: int = 5
    otp_max_attempts: int = 5
    otp_cooldown_seconds: int = 60
    trial_days: int = 14
    invite_ttl_hours: int = 72
    redis_url: str = "redis://localhost:6379/0"
    # TTL store backend — "memory" (single-process, dev/tests default) or
    # "redis" (shared across workers; prod must flip this, 04_TRD §4.6)
    ttl_store_backend: Literal["memory", "redis"] = "memory"
    cors_allow_origins: list[str] = ["http://localhost:3000"]

    # private object storage (P2.13) — MinIO/S3; empty access key ⇒ in-memory
    files_endpoint: str = "http://localhost:9000"
    files_access_key: str = ""
    files_secret_key: str = ""
    files_bucket: str = "bikri-files"

    # provider keys — placeholders until integrations land (P2.x); env-only (hard rule 10)
    whatsapp_graph_version: str = "v21.0"
    whatsapp_access_token: str = ""
    whatsapp_verify_token: str = ""
    whatsapp_app_secret: str = ""
    # PWA push (P2.17; pywebpush per 04_TRD §1.1 ruling R-P20) — VAPID env-only
    # (hard rule 10): private signs sends, public is the browser applicationServerKey
    push_vapid_public_key: str = ""
    push_vapid_private_key: str = ""
    push_vapid_subject: str = ""
    bkash_app_key: str = ""
    bkash_app_secret: str = ""
    bkash_username: str = ""
    bkash_password: str = ""
    nagad_merchant_id: str = ""
    nagad_private_key: str = ""
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    sms_provider_key: str = ""
    sentry_dsn: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
