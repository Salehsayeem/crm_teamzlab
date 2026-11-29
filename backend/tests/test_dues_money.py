"""P2.12 dues money rules — pure decisions (local TDD) + trigger/race (CI, R-P06).

Locked rules (05_Schema §1/§2): NUMERIC(14,2) + Decimal only, never float;
balance always derived (total − Σ payments), never stored; overpayment is
rejected by the payments_no_overpay trigger, race-safe via FOR UPDATE on the
dues row. Aging buckets per FR-603 (R-D2: current / 1–30 / 31–60 / 61–90 /
90+ days past due). Gates per 02_AppFlow §2 (R-D1)."""

import asyncio
import os
import threading
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import CheckConstraint, Numeric, text
from sqlalchemy.exc import DBAPIError

from app.db.session import SessionLocal
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

D = Decimal

# --- pure decision functions (local TDD) ---

AGING_CASES = [
    # (days past due_date, bucket) — boundaries inclusive
    (-5, "current"),
    (0, "current"),  # due today is not yet overdue
    (1, "1_30"),
    (30, "1_30"),
    (31, "31_60"),
    (60, "31_60"),
    (61, "61_90"),
    (90, "61_90"),
    (91, "90_plus"),
    (400, "90_plus"),
    (None, "current"),  # no due date → never aged
]


@pytest.mark.parametrize(("days", "expected"), AGING_CASES)
def test_aging_bucket(days: int | None, expected: str) -> None:
    from app.services.dues_service import aging_bucket

    assert aging_bucket(days) == expected


DAYS_CASES = [
    (date(2026, 3, 10), date(2026, 3, 10), 0),  # due today: not yet overdue
    (date(2026, 3, 9), date(2026, 3, 10), 1),
    (date(2026, 1, 1), date(2026, 3, 10), 68),
    (None, date(2026, 3, 10), None),
]


@pytest.mark.parametrize(("due", "today", "expected"), DAYS_CASES)
def test_days_overdue(due: date | None, today: date, expected: int | None) -> None:
    from app.services.dues_service import days_overdue

    assert days_overdue(due, today) == expected


BALANCE_CASES = [
    # (total, paid, expected wire string) — paisa-exact, fixed-point wire format
    ("100.00", "0.00", "100.00"),
    ("100.00", "60.50", "39.50"),
    ("0.01", "0.01", "0.00"),
    ("1250", "45.5", "1204.50"),
    ("9999999999.99", "0.01", "9999999999.98"),
]


@pytest.mark.parametrize(("total", "paid", "expected"), BALANCE_CASES)
def test_balance_derived_as_money(total: str, paid: str, expected: str) -> None:
    from app.services.dues_service import as_money, balance_of

    assert as_money(balance_of(D(total), D(paid))) == expected


OVERPAY_CASES = [
    # (total, paid, amount, overpay?) — trigger rule: strictly greater fails
    ("100.00", "0.00", "100.00", False),  # exact settle allowed
    ("100.00", "40.00", "60.00", False),
    ("100.00", "40.00", "60.01", True),
    ("100.00", "100.00", "0.01", True),
]


@pytest.mark.parametrize(("total", "paid", "amount", "expected"), OVERPAY_CASES)
def test_would_overpay(
    total: str, paid: str, amount: str, expected: bool
) -> None:
    from app.services.dues_service import would_overpay

    assert would_overpay(D(total), D(paid), D(amount)) is expected


class _FakeOrig(Exception):
    def __init__(self, msg: str, sqlstate: str | None = None) -> None:
        super().__init__(msg)
        self.sqlstate = sqlstate


def _db_error(msg: str, sqlstate: str | None = None) -> DBAPIError:
    return DBAPIError("INSERT INTO payments …", {}, _FakeOrig(msg, sqlstate))


OVERPAY_ERR_CASES = [
    ("trigger raise", _db_error("ERR_OVERPAY: payment 50.00 exceeds …"), True),
    ("other P0001", _db_error("some other policy raise", "P0001"), False),
    ("integrity", _db_error("duplicate key value violates unique …", "23505"), False),
    ("non-db", ValueError("boom"), False),
]


@pytest.mark.parametrize(("name", "exc", "expected"), OVERPAY_ERR_CASES)
def test_is_overpay_db_error(name: str, exc: object, expected: bool) -> None:
    from app.services.dues_service import is_overpay_db_error

    assert is_overpay_db_error(exc) is expected, name


GATE_CASES = [
    # (role, can_read, can_manage) — R-D1: 02_AppFlow §2 route table
    ("owner", True, True),
    ("admin", True, True),
    ("viewer", True, False),
    ("member", False, False),
]


@pytest.mark.parametrize(("role", "read", "manage"), GATE_CASES)
def test_dues_role_gates(role: str, read: bool, manage: bool) -> None:
    from app.services.dues_service import can_manage_dues, can_read_dues

    assert can_read_dues(role) is read
    assert can_manage_dues(role) is manage


def test_unknown_role_denied() -> None:
    from app.services.dues_service import can_manage_dues, can_read_dues

    assert can_read_dues("ghost") is False
    assert can_manage_dues("ghost") is False


# --- model + draft-migration spec (local mirrors of 05_Schema §2) ---


def _dues_tables() -> tuple[object, object]:
    import app.models.dues  # noqa: F401 — registers the tables
    from app.db.base import Base

    return Base.metadata.tables["dues_accounts"], Base.metadata.tables["payments"]


def test_dues_model_spec():
    dues, pay = _dues_tables()
    dues_cols = {c.name for c in dues.columns}
    assert {
        "id",
        "tenant_id",
        "contact_id",
        "deal_id",
        "title",
        "total",
        "status",
        "due_date",
        "created_by",
        "deleted_at",
        "created_at",
        "updated_at",
    } <= dues_cols
    pay_cols = {c.name for c in pay.columns}
    assert {
        "id",
        "tenant_id",
        "dues_account_id",
        "amount",
        "method",
        "paid_at",
        "receipt_file_id",
        "note",
        "entered_by",
        "created_at",
    } <= pay_cols
    # payments hard-deletes, created_at only (05_Schema §2)
    assert "updated_at" not in pay_cols and "deleted_at" not in pay_cols


def test_dues_money_columns_numeric_14_2():
    dues, pay = _dues_tables()
    for table, col in ((dues, "total"), (pay, "amount")):
        c = table.columns[col]
        assert isinstance(c.type, Numeric)
        assert c.type.precision == 14 and c.type.scale == 2
        assert c.nullable is False


def test_dues_check_constraints():
    dues, pay = _dues_tables()
    dues_checks = [str(c.sqltext) for c in dues.constraints if isinstance(c, CheckConstraint)]
    assert any("total > 0" in s for s in dues_checks)
    assert any("open" in s and "settled" in s and "written_off" in s for s in dues_checks)
    pay_checks = [str(c.sqltext) for c in pay.constraints if isinstance(c, CheckConstraint)]
    assert any("amount > 0" in s for s in pay_checks)
    assert any(
        all(m in s for m in ("cash", "bkash", "nagad", "bank", "other"))
        for s in pay_checks
    )


def test_dues_tenant_leads_every_table():
    dues, pay = _dues_tables()
    assert dues.columns["tenant_id"].nullable is False
    assert pay.columns["tenant_id"].nullable is False


def test_draft_migration_spec():
    src = (
        Path(__file__).parents[1] / "alembic" / "versions" / "draft_0006_dues_payments.py"
    ).read_text(encoding="utf-8")
    assert 'down_revision: str | None = "0005"' in src
    assert "chained in wave-1 integration" in src
    # the locked trigger, exactly per 05_Schema §2
    assert "CREATE TRIGGER payments_no_overpay" in src
    assert "BEFORE INSERT ON payments" in src
    assert "FOR EACH ROW" in src
    # race-safety: the trigger locks the dues row before summing (SRS §7)
    assert "FOR UPDATE" in src
    assert "SUM(amount)" in src and "ERR_OVERPAY" in src
    # RLS on both new tenant tables
    assert 'add_tenant_policy("dues_accounts")' in src
    assert 'add_tenant_policy("payments")' in src


# --- DB-bound tests (CI: TEST_DATABASE_URL/TEST_APP_DATABASE_URL; R-P06) ---


def _seed_dues(admin: object) -> dict[str, str]:
    ids = {k: str(uuid.uuid4()) for k in ("tenant", "user", "contact", "account")}
    with admin.begin() as conn:  # type: ignore[attr-defined]
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:t, 'DuesT')"),
            {"t": ids["tenant"]},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": ids["user"], "p": "+8801711111111"},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'owner')"
            ),
            {"t": ids["tenant"], "u": ids["user"]},
        )
        # contacts lands with P2.1 — seed a matching row only when it exists
        if conn.execute(text("SELECT to_regclass('contacts')")).scalar() is not None:
            conn.execute(
                text(
                    "INSERT INTO contacts (id, tenant_id, name, created_by) "
                    "VALUES (:c, :t, 'C', :u)"
                ),
                {"c": ids["contact"], "t": ids["tenant"], "u": ids["user"]},
            )
        conn.execute(
            text(
                "INSERT INTO dues_accounts (id, tenant_id, contact_id, title, total, "
                "status, created_by) VALUES (:a, :t, :c, 'Khata', 100.00, 'open', :u)"
            ),
            {
                "a": ids["account"],
                "t": ids["tenant"],
                "c": ids["contact"],
                "u": ids["user"],
            },
        )
    return ids


@pytest.fixture()
def dues_seed(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    ids = _seed_dues(admin)
    yield ids
    with admin.begin() as conn:
        for stmt in ("payments", "dues_accounts", "user_memberships", "contacts"):
            if conn.execute(text(f"SELECT to_regclass('{stmt}')")).scalar() is not None:
                conn.execute(text(f"DELETE FROM {stmt} WHERE tenant_id = :t"), {"t": ids["tenant"]})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": ids["user"]})
        conn.execute(text("DELETE FROM workspaces WHERE id = :t"), {"t": ids["tenant"]})


def _attempt_payment(app_engine: object, ids: dict[str, str], amount: str, out: dict) -> None:
    conn = app_engine.connect()  # type: ignore[attr-defined]
    try:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{ids['tenant']}'"))
            try:
                conn.execute(
                    text(
                        "INSERT INTO payments (tenant_id, dues_account_id, amount, method, "
                        "entered_by) VALUES (:t, :a, :amt, 'cash', :u)"
                    ),
                    {
                        "t": ids["tenant"],
                        "a": ids["account"],
                        "amt": D(amount),
                        "u": ids["user"],
                    },
                )
                out["result"] = "ok"
            except DBAPIError as exc:
                out["result"] = "fail"
                out["detail"] = str(getattr(exc, "orig", exc))
    finally:
        conn.close()


def _paid_total(admin: object) -> Decimal:
    with admin.begin() as conn:  # type: ignore[attr-defined]
        row = conn.execute(text("SELECT COALESCE(SUM(amount), 0) FROM payments"))
        return Decimal(str(row.scalar()))


def test_trigger_blocks_overpayment(pg_engines, dues_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    out1: dict = {}
    out2: dict = {}
    _attempt_payment(app_engine, dues_seed, "60.00", out1)
    _attempt_payment(app_engine, dues_seed, "50.00", out2)
    assert out1["result"] == "ok", out1
    assert out2["result"] == "fail", out2
    assert "ERR_OVERPAY" in out2["detail"], out2
    assert _paid_total(_admin) == D("60.00")


def test_exact_balance_payment_allowed(pg_engines, dues_seed):  # noqa: F811
    admin, app_engine = pg_engines
    out1: dict = {}
    out2: dict = {}
    _attempt_payment(app_engine, dues_seed, "60.00", out1)
    _attempt_payment(app_engine, dues_seed, "40.00", out2)
    assert out1["result"] == "ok" and out2["result"] == "ok", (out1, out2)
    assert _paid_total(admin) == D("100.00")


def test_overpay_scoped_to_one_account(pg_engines, dues_seed):  # noqa: F811
    admin, app_engine = pg_engines
    second = str(uuid.uuid4())
    with admin.begin() as conn:  # type: ignore[attr-defined]
        conn.execute(
            text(
                "INSERT INTO dues_accounts (id, tenant_id, contact_id, title, total, "
                "status, created_by) VALUES (:a, :t, :c, 'Other', 100.00, 'open', :u)"
            ),
            {
                "a": second,
                "t": dues_seed["tenant"],
                "c": dues_seed["contact"],
                "u": dues_seed["user"],
            },
        )
    ids = {**dues_seed, "account": second}
    out: dict = {}
    _attempt_payment(app_engine, ids, "100.00", out)
    assert out["result"] == "ok", out
    assert _paid_total(admin) == D("100.00")


def test_concurrent_double_pay_exactly_one_fails(pg_engines, dues_seed):  # noqa: F811
    """Two connections race two 60.00 payments on a 100.00 account.

    Exactly one insert must commit; the trigger's FOR UPDATE lock serializes
    them so the second sees the first and raises. A trigger without the lock
    lets both through and fails this test."""
    admin, app_engine = pg_engines
    conn1 = app_engine.connect()
    out2: dict = {}
    try:
        tx1 = conn1.begin()
        conn1.execute(text(f"SET LOCAL app.tenant_id = '{dues_seed['tenant']}'"))
        conn1.execute(
            text(
                "INSERT INTO payments (tenant_id, dues_account_id, amount, method, "
                "entered_by) VALUES (:t, :a, :amt, 'cash', :u)"
            ),
            {
                "t": dues_seed["tenant"],
                "a": dues_seed["account"],
                "amt": D("60.00"),
                "u": dues_seed["user"],
            },
        )
        th = threading.Thread(
            target=_attempt_payment, args=(app_engine, dues_seed, "60.00", out2)
        )
        th.start()
        tx1.commit()  # release the row lock; the racer re-evaluates and must fail
        th.join(timeout=30)
        assert not th.is_alive(), "racer hung — overpay trigger is not locking"
    finally:
        conn1.close()
    assert out2["result"] == "fail", out2
    assert "ERR_OVERPAY" in out2["detail"], out2
    assert _paid_total(admin) == D("60.00")


def test_dues_rls_no_tenant_guc_zero_rows(pg_engines, dues_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM dues_accounts")).scalar() == 0
        assert conn.execute(text("SELECT count(*) FROM payments")).scalar() == 0


def test_dues_rls_other_tenant_sees_zero_rows(pg_engines, dues_seed):  # noqa: F811
    _admin, app_engine = pg_engines
    other = uuid.uuid4()
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{other}'"))
            assert conn.execute(text("SELECT count(*) FROM dues_accounts")).scalar() == 0
            assert conn.execute(text("SELECT count(*) FROM payments")).scalar() == 0


def test_add_payment_maps_overpay_and_derives_balance(pg_engines, dues_seed):  # noqa: F811
    """Service path on the real DB: payment lands, balance derives, overpay
    surfaces as ERR_OVERPAY (ApiError), the settling payment commits."""
    _admin, app_engine = pg_engines
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.db.session import reset_engines

    reset_engines()
    from app.core.responses import ApiError
    from app.db.repository import TenantRepository
    from app.services import dues_service

    async def scenario() -> None:
        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(
                    text(f"SET LOCAL app.tenant_id = '{dues_seed['tenant']}'")
                )
                repo = TenantRepository(session, uuid.UUID(dues_seed["tenant"]))
                res = await dues_service.add_payment(
                    session,
                    repo,
                    uuid.UUID(dues_seed["user"]),
                    uuid.UUID(dues_seed["account"]),
                    amount=D("60.00"),
                    method="cash",
                    paid_at=None,
                    receipt_file_id=None,
                    note=None,
                )
                assert res["balance"] == "40.00"
                assert res["status"] == "open"
                with pytest.raises(ApiError) as excinfo:
                    await dues_service.add_payment(
                        session,
                        repo,
                        uuid.UUID(dues_seed["user"]),
                        uuid.UUID(dues_seed["account"]),
                        amount=D("50.00"),
                        method="bkash",
                        paid_at=None,
                        receipt_file_id=None,
                        note=None,
                    )
                assert excinfo.value.code == "ERR_OVERPAY"
                settle = await dues_service.add_payment(
                    session,
                    repo,
                    uuid.UUID(dues_seed["user"]),
                    uuid.UUID(dues_seed["account"]),
                    amount=D("40.00"),
                    method="bank",
                    paid_at=None,
                    receipt_file_id=None,
                    note=None,
                )
                assert settle["balance"] == "0.00"
                assert settle["status"] == "settled"  # R-D3: derived threshold

    try:
        asyncio.run(scenario())
    finally:
        os.environ.pop("APP_DATABASE_URL", None)
        from app.db.session import reset_engines

        reset_engines()
    assert _paid_total(_admin) == D("100.00")


def test_dues_status_written_off_storable(pg_engines, migrated_db):  # noqa: F811
    """P2.12 defect found by the dashboard agent: status varchar(10) cannot
    store 'written_off' (11 chars) although the CHECK admits it."""
    admin, _app = pg_engines
    from sqlalchemy import text

    tid = str(uuid.uuid4())
    cid = str(uuid.uuid4())
    uid = str(uuid.uuid4())
    did = str(uuid.uuid4())
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:t, 'W')"), {"t": tid}
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p) ON CONFLICT DO NOTHING"),
            {"u": uid, "p": "+8801700000399"},
        )
        conn.execute(
            text("INSERT INTO contacts (id, tenant_id, name, created_by) VALUES (:c, :t, 'C', :u)"),
            {"c": cid, "t": tid, "u": uid},
        )
        conn.execute(
            text(
                "INSERT INTO dues_accounts (id, tenant_id, contact_id, created_by,"
                " title, total, status)"
                " VALUES (:d, :t, :c, :u, 'D', 100.00, 'written_off')"
            ),
            {"d": did, "t": tid, "c": cid, "u": uid},
        )
        stored = conn.execute(
            text("SELECT status FROM dues_accounts WHERE id = :d"), {"d": did}
        ).scalar()
        assert stored == "written_off"
        conn.execute(text("DELETE FROM dues_accounts WHERE id = :d"), {"d": did})
        conn.execute(text("DELETE FROM contacts WHERE id = :c"), {"c": cid})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
        conn.execute(text("DELETE FROM workspaces WHERE id = :t"), {"t": tid})
