from celery import Celery

from app.core.config import get_settings

# one config source (Settings, env-only) — broker and result backend must not
# share the same redis db (review fix round). REDIS_URL must carry a /db suffix
# (see .env.example).
settings = get_settings()
celery_app = Celery(
    "bikri",
    broker=settings.redis_url,
    backend=settings.redis_url.rsplit("/", 1)[0] + "/1",
)
# queue split (default/messaging/sync/reminders) lands with TECH §6 task wiring (P2.x)
celery_app.conf.task_default_queue = "default"
