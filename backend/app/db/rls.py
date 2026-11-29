"""RLS policy DDL — locked contract in 05_Schema §3 (TECH §14.7)."""

TENANT_TABLES: list[str] = [
    "user_memberships",
    "contacts",
    "companies",
    "custom_fields",
    "import_jobs",
    "import_row_errors",
    "pipelines",
    "stages",
    "deals",
    "activities",
    "dues_accounts",
    "payments",
    # P2.13+ appends: audit_logs, subscriptions, invoices, files, messages, channel_accounts
]


def add_tenant_policy(table: str) -> str:
    """Return the three statements enabling tenant isolation on `table`.

    Text comparison (missing_ok + empty-string safe): after SET LOCAL +
    COMMIT the custom-GUC placeholder reads as '' — casting that to uuid
    would raise on pooled connections; text comparison yields no rows."""

    cond = "(tenant_id::text = current_setting('app.tenant_id', true))"
    return (
        f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY; "
        f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY; "
        f"CREATE POLICY tenant_isolation ON {table} "
        f"USING {cond} WITH CHECK {cond}"
    )
