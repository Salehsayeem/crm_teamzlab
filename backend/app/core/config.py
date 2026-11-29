from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    env: str = "local"
    database_url: str = "postgresql+psycopg://bikri:bikri@localhost:5432/bikri"
    redis_url: str = "redis://localhost:6379/0"
    cors_allow_origins: list[str] = ["http://localhost:3000"]

    # provider keys — placeholders until integrations land (P2.x); env-only (hard rule 10)
    whatsapp_graph_version: str = "v21.0"
    whatsapp_access_token: str = ""
    whatsapp_verify_token: str = ""
    whatsapp_app_secret: str = ""
    bkash_app_key: str = ""
    bkash_app_secret: str = ""
    bkash_username: str = ""
    bkash_password: str = ""
    nagad_merchant_id: str = ""
    nagad_private_key: str = ""
    stripe_secret_key: str = ""
    sms_provider_key: str = ""
    sentry_dsn: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
