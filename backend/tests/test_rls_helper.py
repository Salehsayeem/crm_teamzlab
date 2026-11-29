"""P1.2 RLS helper spec — DDL must match the locked contract in 05_Schema §3."""

from app.db.rls import TENANT_TABLES, add_tenant_policy


def test_policy_ddl_matches_locked_contract():
    ddl = add_tenant_policy("contacts")
    assert "ENABLE ROW LEVEL SECURITY" in ddl
    assert "FORCE ROW LEVEL SECURITY" in ddl
    assert "CREATE POLICY tenant_isolation ON contacts" in ddl
    # text comparison: missing GUC -> NULL, SET LOCAL + COMMIT placeholder -> ''
    # both yield "no rows" (P1.4 gate) without uuid-cast errors (R-P16)
    assert (
        "USING (tenant_id::text = current_setting('app.tenant_id', true))" in ddl
    )
    assert (
        "WITH CHECK (tenant_id::text = current_setting('app.tenant_id', true))" in ddl
    )


def test_ddl_is_semicolon_separated_statements():
    ddl = add_tenant_policy("user_memberships")
    statements = [s.strip() for s in ddl.split(";") if s.strip()]
    assert len(statements) == 3
    assert all("user_memberships" in s for s in statements)


def test_tenant_tables_registry_has_phase1_tables():
    assert "user_memberships" in TENANT_TABLES


def test_tenant_tables_cover_all_tenant_tables():
    """R-P16 fix-forward: every Base table with tenant_id must be covered.

    Coverage = TENANT_TABLES (policies replayed by registry migrations) or
    DRAFT_POLICY_TABLES (policies shipped inside the table's own draft
    migration, R-G6 — the controller folds them into TENANT_TABLES at
    re-chain)."""
    from app.db.base import Base
    from app.db.rls import TENANT_TABLES, DRAFT_POLICY_TABLES

    with_tenant = {
        name
        for name, table in Base.metadata.tables.items()
        if "tenant_id" in table.columns
    }
    missing = with_tenant - set(TENANT_TABLES) - DRAFT_POLICY_TABLES
    assert not missing, f"tenant tables missing from TENANT_TABLES: {missing}"
