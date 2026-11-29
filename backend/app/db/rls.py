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
    # P2.13+ appends: audit_logs, subscriptions, invoices, files
]

# P2.14 (R-G6): tenant tables whose policies ship inside draft_0009 instead of
# TENANT_TABLES — 0008 replays add_tenant_policy over TENANT_TABLES and runs
# BEFORE draft_0009 creates these tables, so listing them here would break the
# fresh-DB migration chain. Controller folds these into TENANT_TABLES (and
# drops this registry) when re-chaining the drafts.
DRAFT_POLICY_TABLES: frozenset[str] = frozenset(
    {"channel_accounts", "messages", "lead_inbox"}
)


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
