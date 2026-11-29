import importlib


def test_celery_broker_reads_env(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://testhost:6379/9")
    import app.tasks.celery_app as m

    importlib.reload(m)
    assert m.celery_app.conf.broker_url == "redis://testhost:6379/9"


def test_celery_default_queue(monkeypatch):
    monkeypatch.setenv("REDIS_URL", "redis://testhost:6379/9")
    import app.tasks.celery_app as m

    importlib.reload(m)
    assert m.celery_app.conf.task_default_queue == "default"
