"""P1.1 model spec — mirrors 05_Schema §2 Phase 1 exactly (locked)."""

from sqlalchemy import CheckConstraint, DateTime, UniqueConstraint

SPEC = {
    "users": [
        "phone",
        "email",
        "password_hash",
        "phone_verified",
        "locale",
        "numerals_pref",
        "is_staff",
        "deleted_at",
        "created_at",
        "updated_at",
    ],
    "workspaces": [
        "name",
        "plan",
        "currency",
        "locale_default",
        "timezone",
        "trial_ends_at",
        "owner_onboarded",
        "created_at",
        "updated_at",
    ],
    "user_memberships": [
        "tenant_id",
        "user_id",
        "role",
        "invited_by",
        "invited_at",
        "joined_at",
        "deactivated_at",
    ],
    "otp_codes": [
        "purpose",
        "target",
        "code_hash",
        "expires_at",
        "attempts",
        "consumed_at",
        "created_at",
    ],
    "refresh_tokens": [
        "user_id",
        "family_id",
        "token_hash",
        "device",
        "ip",
        "expires_at",
        "revoked_at",
        "replaced_by",
    ],
}


def test_tenancy_tables_exist():
    from app.db.base import Base

    missing = [t for t in SPEC if t not in Base.metadata.tables]
    assert not missing, f"missing tables: {missing}"


def test_required_columns_present():
    from app.db.base import Base

    for t, cols in SPEC.items():
        have = {c.name for c in Base.metadata.tables[t].columns}
        missing = [c for c in cols if c not in have]
        assert not missing, f"{t} missing columns: {missing}"


def test_users_check_phone_or_email():
    from app.db.base import Base

    table = Base.metadata.tables["users"]
    checks = [
        str(c.sqltext) for c in table.constraints if isinstance(c, CheckConstraint)
    ]
    assert any("phone" in s and "email" in s for s in checks), checks


def test_membership_unique_tenant_user():
    from app.db.base import Base

    table = Base.metadata.tables["user_memberships"]
    uniq = [
        tuple(col.name for col in u.columns)
        for u in table.constraints
        if isinstance(u, UniqueConstraint)
    ]
    assert ("tenant_id", "user_id") in uniq, uniq


def test_otp_and_refresh_indexes():
    from app.db.base import Base

    otp = Base.metadata.tables["otp_codes"]
    assert any(
        {"target", "purpose"} <= {c.name for c in ix.columns} for ix in otp.indexes
    )
    rt = Base.metadata.tables["refresh_tokens"]
    assert any(
        {"user_id", "expires_at"} <= {c.name for c in ix.columns} for ix in rt.indexes
    )
    assert rt.columns["token_hash"].unique is True


def test_workspace_defaults_and_currency():
    from app.db.base import Base

    cols = {c.name: c for c in Base.metadata.tables["workspaces"].columns}
    assert cols["currency"].default is not None
    assert "BDT" in str(cols["currency"].default.arg)
    assert cols["owner_onboarded"].default is not None
    assert cols["timezone"].default is not None
    assert "Dhaka" in str(cols["timezone"].default.arg)


def test_timestamps_timezone_aware():
    from app.db.base import Base

    for t in SPEC:
        table = Base.metadata.tables[t]
        for name in ("created_at", "updated_at"):
            col = table.columns.get(name)
            if col is not None:
                assert isinstance(col.type, DateTime) and col.type.timezone, (
                    f"{t}.{name} not timestamptz"
                )


def test_role_check_constraints_present():
    from app.db.base import Base

    m_table = Base.metadata.tables["user_memberships"]
    role_checks = [
        str(c.sqltext) for c in m_table.constraints if isinstance(c, CheckConstraint)
    ]
    assert any("owner" in s and "viewer" in s for s in role_checks), role_checks
