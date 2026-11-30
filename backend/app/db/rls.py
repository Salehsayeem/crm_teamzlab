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
    "channel_accounts",
    "messages",
    "lead_inbox",
    # P2.17 (draft_0012) — policy ships inside the draft (R-P18); re-chain folds the registry
    "push_subscriptions",
    # P2.13+ appends: audit_logs, subscriptions, invoices, files
    "subscriptions",  # P2.16 — policy ships inside draft_0011 (R-P18: migrations
    "invoices",  # P2.16 — never iterate this mutable registry)
    # P2.13+ appends: audit_logs, files
    "files",
    # P2.15+ appends: audit_logs, subscriptions, invoices
    # P2.15 (0011) — policy ships inside the migration (R-P18); re-chain folds the registry
    "audit_logs",
    # wave A3 (0015) — policy ships inside the migration (R-P18)
    "saved_views",
]

# P2.14 (R-G6): tenant tables whose policies ship inside 0010 instead of
# TENANT_TABLES — 0008 runs BEFORE 0010 creates these tables, so listing them
# in TENANT_TABLES would break the fresh-DB migration chain. The coverage
# test counts the union of both registries.
DRAFT_POLICY_TABLES: frozenset[str] = frozenset({"channel_accounts", "messages", "lead_inbox"})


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
