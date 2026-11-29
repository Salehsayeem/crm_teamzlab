"""P1.2 RLS helper spec — DDL must match the locked contract in 05_Schema §3."""

from app.db.rls import TENANT_TABLES, add_tenant_policy


def test_policy_ddl_matches_locked_contract():
    ddl = add_tenant_policy("contacts")
    assert "ENABLE ROW LEVEL SECURITY" in ddl
    assert "FORCE ROW LEVEL SECURITY" in ddl
    assert "CREATE POLICY tenant_isolation ON contacts" in ddl
    # missing_ok=true: no app.tenant_id set -> NULL comparison -> 0 rows (P1.4 gate)
    assert "USING (tenant_id = current_setting('app.tenant_id', true)::uuid)" in ddl
    assert (
        "WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)" in ddl
    )


def test_ddl_is_semicolon_separated_statements():
    ddl = add_tenant_policy("user_memberships")
    statements = [s.strip() for s in ddl.split(";") if s.strip()]
    assert len(statements) == 3
    assert all("user_memberships" in s for s in statements)


def test_tenant_tables_registry_has_phase1_tables():
    assert "user_memberships" in TENANT_TABLES
