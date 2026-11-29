import uuid
from typing import Any

from sqlalchemy import Select
from sqlalchemy.ext.asyncio import AsyncSession


class TenantRepository:
    """Tenant-scoped repository base: constructed per request with the JWT's
    tid; every statement goes through tenant_filter so application filtering
    and RLS (SET LOCAL app.tenant_id) agree (05_Schema §3)."""

    def __init__(self, session: AsyncSession, tenant_id: uuid.UUID) -> None:
        self.session = session
        self.tenant_id = uuid.UUID(str(tenant_id))

    def tenant_filter(self, model: Any, stmt: Select[Any]) -> Select[Any]:
        return stmt.where(model.tenant_id == self.tenant_id)
