import uuid

import pytest


def test_tenant_guc_sql_quotes_uuid():
    from app.core.tenant import tenant_guc_sql

    tid = uuid.UUID("0b5e6c66-6e5a-4f57-9a72-2f6d0f2f6f6a")
    assert tenant_guc_sql(tid) == f"SET LOCAL app.tenant_id = '{tid}'"


def test_tenant_guc_sql_rejects_non_uuid():
    from app.core.tenant import tenant_guc_sql

    with pytest.raises(ValueError):
        tenant_guc_sql("1; DROP TABLE users")


def test_claims_shape():
    from app.core.tenant import TenantClaims

    c = TenantClaims(sub=uuid.uuid4(), tid=uuid.uuid4(), role="owner")
    assert c.role == "owner"


def test_config_app_database_url_falls_back(monkeypatch):
    monkeypatch.delenv("APP_DATABASE_URL", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    from app.core.config import Settings

    s = Settings(_env_file=None)
    assert s.app_database_url == s.database_url
