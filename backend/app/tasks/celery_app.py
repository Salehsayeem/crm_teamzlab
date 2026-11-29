import os

from celery import Celery

celery_app = Celery(
    "bikri",
    broker=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
    backend=os.getenv("REDIS_URL", "redis://localhost:6379/1"),
)
# queue split (default/messaging/sync/reminders) lands with TECH §6 task wiring (P2.x)
celery_app.conf.task_default_queue = "default"
