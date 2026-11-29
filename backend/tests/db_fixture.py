"""Shared PG fixtures for DB-bound tests (R-P06: executed in CI, skipped locally).

CI provides:
- TEST_DATABASE_URL     — migration/admin role connection (runs alembic)
- TEST_APP_DATABASE_URL — bikri_app role connection (NOBYPASSRLS; the role the app uses)
"""

import os

import pytest
from sqlalchemy import create_engine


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
    os.environ["DATABASE_URL"] = str(admin.url)
    from alembic import command
    from alembic.config import Config

    cfg = Config("alembic.ini")
    command.upgrade(cfg, "head")
    yield admin
    command.downgrade(cfg, "base")
