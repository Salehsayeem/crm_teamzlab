"""Engines are built lazily at first use so tests that set env/override
settings before their first connection get the right role (P1.3/P1.4)."""

from functools import lru_cache
from typing import Any

from sqlalchemy import create_engine, event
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


def schedule_dispatch(session: AsyncSession, task: Any, kwargs: dict[str, Any]) -> None:
    """Queue a Celery dispatch to fire AFTER the session's transaction commits.

    Dispatching before commit loses jobs to faster workers (review Important 3)."""
    pending = session.info.setdefault("pending_dispatches", [])
    pending.append((task, kwargs))


@event.listens_for(Session, "after_commit")
def _fire_pending_dispatches(session: Session) -> None:
    pending = session.info.pop("pending_dispatches", None)
    if not pending:
        return
    for task, kwargs in pending:
        task.apply_async(kwargs=kwargs)
