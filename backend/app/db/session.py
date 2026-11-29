from sqlalchemy import create_engine
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.core.config import get_settings

settings = get_settings()

# app runtime role engine — RLS applies to everything it touches (05_Schema §3)
app_engine = create_async_engine(settings.app_database_url, pool_pre_ping=True)
SessionLocal = async_sessionmaker(app_engine, expire_on_commit=False)

# worker/sync engine for Celery jobs (same app role, R-P09 transaction pooling)
sync_engine = create_engine(settings.app_database_url, pool_pre_ping=True)
SyncSessionLocal = sessionmaker(sync_engine, expire_on_commit=False)
