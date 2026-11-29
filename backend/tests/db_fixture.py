"""Shared PG fixtures for DB-bound tests (R-P06: executed in CI, skipped locally).

CI provides:
- TEST_DATABASE_URL     — migration/admin role connection (runs alembic)
- TEST_APP_DATABASE_URL — bikri_app role connection (NOBYPASSRLS; the role the app uses)
"""

import os
from pathlib import Path

import pytest
from sqlalchemy import create_engine


def _load_local_env() -> None:
    """backend/.env (gitignored) can carry local DB URLs without shell exports."""
    env_file = Path(__file__).resolve().parent.parent / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip())


_load_local_env()


def _pg_urls() -> tuple[str, str] | None:
    admin = os.getenv("TEST_DATABASE_URL")
    app = os.getenv("TEST_APP_DATABASE_URL")
    if not admin or not app:
        return None
    return admin, app


@pytest.fixture(scope="session")
def pg_engines() -> tuple[object, object]:
    urls = _pg_urls()
    if urls is None:
        pytest.skip("TEST_DATABASE_URL/TEST_APP_DATABASE_URL not set — R-P06: runs in CI")
    admin_url, app_url = urls
    admin = create_engine(admin_url)
    app_engine = create_engine(app_url)
    yield admin, app_engine
    admin.dispose()
    app_engine.dispose()


@pytest.fixture(scope="session")
def migrated_db(pg_engines: tuple[object, object]) -> object:
    admin, _app = pg_engines
    # str(engine.url) masks the password as *** — pass the raw URL (found the
    # hard way: masked string caused every DB-bound test to fail auth)
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    from alembic import command
    from alembic.config import Config

    cfg = Config("alembic.ini")
    command.upgrade(cfg, "head")
    yield admin
    command.downgrade(cfg, "base")
