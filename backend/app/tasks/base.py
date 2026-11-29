import uuid
from collections.abc import Callable
from typing import Any

from sqlalchemy import text

from app.core.tenant import tenant_guc_sql
from app.db.session import SyncSessionLocal


def run_in_tenant(tenant_id: uuid.UUID, job: Callable[[Any], None]) -> None:
    """Run a worker job inside one transaction with app.tenant_id SET LOCAL
    (05_Schema §3 — Celery follows the same rule per task transaction)."""
    tid = uuid.UUID(str(tenant_id))
    with SyncSessionLocal() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(tid)))
            job(session)
