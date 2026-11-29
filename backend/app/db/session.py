"""Engines are built lazily at first use so tests that set env/override
settings before their first connection get the right role (P1.3/P1.4)."""

from functools import lru_cache

from sqlalchemy import create_engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings


@lru_cache(maxsize=1)
def _async_factory() -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(
        create_async_engine(get_settings().app_database_url, pool_pre_ping=True),
        expire_on_commit=False,
    )


@lru_cache(maxsize=1)
def _sync_factory() -> sessionmaker[Session]:
    return sessionmaker(
        create_engine(get_settings().app_database_url, pool_pre_ping=True),
        expire_on_commit=False,
    )


def SessionLocal() -> AsyncSession:
    return _async_factory()()


def SyncSessionLocal() -> Session:
    return _sync_factory()()


def reset_engines() -> None:
    """Drop cached engines + settings so the next use re-reads env (tests)."""
    get_settings.cache_clear()
    _async_factory.cache_clear()
    _sync_factory.cache_clear()
