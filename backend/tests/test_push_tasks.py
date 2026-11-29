"""P2.17 Celery reminder task — routes to the `reminders` queue (plan P2.17)
and runs the overdue query + push send inside run_in_tenant (worker context:
sync session with app.tenant_id SET LOCAL, 05_Schema §3)."""

import json
import uuid

import pytest

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401
from tests.test_push_service import (  # noqa: F401
    TENANT_A,
    USER_A,
    FakePush,
    _add_activity,
    _subscribe,
    seeded,
    vapid_env,
)


def test_task_routes_to_reminders_queue():
    import app.tasks.push_tasks  # noqa: F401 — registers the route table
    from app.tasks import push_tasks
    from app.tasks.celery_app import celery_app

    assert push_tasks.send_task_reminders.name == "push.send_task_reminders"
    route = celery_app.amqp.router.route({}, "push.send_task_reminders")
    assert route["queue"].name == "reminders"
    assert celery_app.conf.task_default_queue == "default"  # others unaffected


def test_send_task_reminders_sends_via_run_in_tenant(
    seeded, monkeypatch, vapid_env, pg_engines  # noqa: F811
):
    # seeded brings tenants/users; the subscription is this test's own state
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-task")
    _add_activity(pg_engines[0], str(uuid.uuid4()), "Overdue task", USER_A, -2)
    fake = FakePush()
    from app.services import push_service
    from app.tasks import push_tasks

    monkeypatch.setattr(push_service, "webpush", fake)
    counts = push_tasks.send_task_reminders(TENANT_A)
    assert counts == {"sent": 1, "pruned": 0}
    assert [c["endpoint"] for c in fake.calls] == ["https://push.example.com/ep-task"]
    payload = json.loads(str(fake.calls[0]["data"]))
    assert payload["kind"] == "task_reminder"
    assert payload["count"] == 1


def test_send_task_reminders_empty_tenant_is_quiet(seeded, monkeypatch, vapid_env):  # noqa: F811
    fake = FakePush()
    from app.services import push_service
    from app.tasks import push_tasks

    monkeypatch.setattr(push_service, "webpush", fake)
    assert push_tasks.send_task_reminders(TENANT_A) == {"sent": 0, "pruned": 0}
    assert fake.calls == []


@pytest.mark.parametrize("bad", ["not-a-uuid", ""])
def test_task_rejects_non_uuid_tenant(bad):
    from app.tasks import push_tasks

    with pytest.raises(ValueError):
        push_tasks.send_task_reminders(bad)
