"""PWA push tasks (P2.17) — reminder sends ride the `reminders` queue
(plan P2.17). task_routes lives here rather than celery_app.py: each wave
owns its routes; the controller may hoist them at re-chain (R-J8)."""

import uuid
from typing import Any

from app.services import push_service
from app.tasks.base import run_in_tenant
from app.tasks.celery_app import celery_app

celery_app.conf.task_routes = {
    **(celery_app.conf.task_routes or {}),
    "push.send_task_reminders": {"queue": "reminders"},
}


@celery_app.task(name="push.send_task_reminders")  # type: ignore[misc]
def send_task_reminders(tenant_id: str) -> dict[str, int]:
    """Overdue open tasks → one push per subscription of each assignee."""
    tid = uuid.UUID(str(tenant_id))
    counts: dict[str, int] = {"sent": 0, "pruned": 0}

    def job(session: Any) -> None:
        counts.update(push_service.send_task_reminders(session, tid))

    run_in_tenant(tid, job)
    return counts
