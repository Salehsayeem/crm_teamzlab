import importlib

import pytest

from app.core.config import get_settings


@pytest.fixture()
def celery_module(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://testhost:6379/9")
    get_settings.cache_clear()
    import app.tasks.celery_app as m

    importlib.reload(m)
    yield m
    # clear the lru_cache so the test-env Settings cannot leak to later tests;
    # celery_app stays reloaded on test env (nothing else consumes it)
    get_settings.cache_clear()


def test_celery_broker_reads_settings_env(celery_module):
    assert celery_module.celery_app.conf.broker_url == "redis://testhost:6379/9"


def test_celery_result_backend_separated_from_broker(celery_module):
    broker = celery_module.celery_app.conf.broker_url
    backend = celery_module.celery_app.conf.result_backend
    assert backend.endswith("/1")
    assert backend != broker


def test_celery_default_queue(celery_module):
    assert celery_module.celery_app.conf.task_default_queue == "default"
