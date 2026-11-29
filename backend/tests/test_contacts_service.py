"""P2.1–P2.3/P2.6 contacts domain — model spec (05_Schema §2) + pure TDD.

DB round-trips live in test_contacts_api.py (R-P06: CI runs them on pg16).
"""

import uuid
from datetime import datetime, timezone

# ---------------------------------------------------------------------------
# Model spec — mirrors 05_Schema §2 "Phase 2 — CRM Core" exactly (locked)
# ---------------------------------------------------------------------------


def _table(name: str):
    import app.models.contacts  # noqa: F401 — registers Phase-2 tables
    from app.db.base import Base

    return Base.metadata.tables[name]


CONTACT_SPEC = [
    "tenant_id",
    "name",
    "primary_phone",
    "secondary_phone",
    "email",
    "address",
    "company_id",
    "owner_id",
    "tags",
    "custom",
    "created_by",
    "deleted_at",
    "created_at",
    "updated_at",
]
COMPANY_SPEC = [
    "tenant_id",
    "name",
    "domain",
    "address",
    "custom",
    "created_by",
    "deleted_at",
    "created_at",
    "updated_at",
]
CUSTOM_FIELD_SPEC = [
    "tenant_id",
    "entity",
    "key",
    "label",
    "type",
    "options",
    "required",
    "position",
]
IMPORT_JOB_SPEC = [
    "tenant_id",
    "created_by",
    "entity",
    "status",
    "total_rows",
    "imported_rows",
    "skipped_rows",
    "failed_rows",
    "mapping",
    "error_report_file_id",
    "finished_at",
]
IMPORT_ROW_ERROR_SPEC = [
    "tenant_id",
    "import_job_id",
    "row_number",
    "column_name",
    "error_code",
    "raw_value",
]


def test_phase2_tables_exist():
    import app.models.contacts  # noqa: F401
    from app.db.base import Base

    want = {"contacts", "companies", "custom_fields", "import_jobs", "import_row_errors"}
    assert want <= set(Base.metadata.tables), sorted(want - set(Base.metadata.tables))


def test_contacts_columns_match_schema():
    have = {c.name for c in _table("contacts").columns}
    assert set(CONTACT_SPEC) <= have, sorted(set(CONTACT_SPEC) - have)


def test_companies_columns_match_schema():
    have = {c.name for c in _table("companies").columns}
    assert set(COMPANY_SPEC) <= have, sorted(set(COMPANY_SPEC) - have)


def test_custom_fields_columns_match_schema():
    have = {c.name for c in _table("custom_fields").columns}
    assert set(CUSTOM_FIELD_SPEC) <= have, sorted(set(CUSTOM_FIELD_SPEC) - have)


def test_import_tables_columns_match_schema():
    job = {c.name for c in _table("import_jobs").columns}
    rowerr = {c.name for c in _table("import_row_errors").columns}
    assert set(IMPORT_JOB_SPEC) <= job, sorted(set(IMPORT_JOB_SPEC) - job)
    assert set(IMPORT_ROW_ERROR_SPEC) <= rowerr, sorted(set(IMPORT_ROW_ERROR_SPEC) - rowerr)


def test_contact_dedupe_partial_unique_index():
    # UNIQUE (tenant_id, primary_phone) WHERE deleted_at IS NULL AND primary_phone IS NOT NULL
    contacts = _table("contacts")
    hits = [
        ix
        for ix in contacts.indexes
        if ix.unique and {c.name for c in ix.columns} == {"tenant_id", "primary_phone"}
    ]
    assert len(hits) == 1, contacts.indexes
    where_sql = str(hits[0].dialect_options["postgresql"]["where"])
    assert "deleted_at" in where_sql and "primary_phone IS NOT NULL" in where_sql


def test_contacts_secondary_indexes():
    contacts = _table("contacts")
    cols = [{c.name for c in ix.columns} for ix in contacts.indexes]
    assert {"tenant_id", "owner_id"} in cols, cols
    gin = [ix for ix in contacts.indexes if "tags" in {c.name for c in ix.columns}]
    assert gin and gin[0].dialect_options["postgresql"]["using"] == "gin"


def test_companies_name_index():
    companies = _table("companies")
    assert any(
        {c.name for c in ix.columns} == {"tenant_id", "name"} for ix in companies.indexes
    ), companies.indexes


def test_custom_fields_unique_tenant_entity_key():
    from sqlalchemy import UniqueConstraint

    cf = _table("custom_fields")
    uniq = [
        tuple(c.name for c in u.columns)
        for u in cf.constraints
        if isinstance(u, UniqueConstraint)
    ]
    assert ("tenant_id", "entity", "key") in uniq, uniq


def test_enum_check_constraints():
    from sqlalchemy import CheckConstraint

    checks = {
        t: [str(c.sqltext) for c in _table(t).constraints if isinstance(c, CheckConstraint)]
        for t in ("contacts", "custom_fields", "import_jobs", "import_row_errors")
    }
    # custom_fields.entity + type; import_jobs.entity + status are the locked enums
    assert any("contact" in s and "company" in s and "deal" in s for s in checks["custom_fields"])
    assert any(
        "'text'" in s and "'multiselect'" in s for s in checks["custom_fields"]
    ), checks["custom_fields"]
    assert any("'contact'" in s for s in checks["import_jobs"]), checks["import_jobs"]
    assert any("'pending'" in s and "'done'" in s for s in checks["import_jobs"]), checks


def test_row_errors_index_job_row():
    ire = _table("import_row_errors")
    assert any(
        {c.name for c in ix.columns} == {"import_job_id", "row_number"} for ix in ire.indexes
    ), ire.indexes


def test_timestamps_timezone_aware_phase2():
    from sqlalchemy import DateTime

    for t in ("contacts", "companies", "custom_fields", "import_jobs", "import_row_errors"):
        for name in ("created_at", "updated_at"):
            col = _table(t).columns.get(name)
            assert col is not None and isinstance(col.type, DateTime) and col.type.timezone


# ---------------------------------------------------------------------------
# Cursor pagination (keyset: created_at + id, base64url opaque token)
# ---------------------------------------------------------------------------


def test_cursor_roundtrip():
    from app.services.contacts_service import decode_cursor, encode_cursor

    ts = datetime(2026, 11, 29, 12, 30, 45, tzinfo=timezone.utc)
    cid = uuid.uuid4()
    ts2, cid2 = decode_cursor(encode_cursor(ts, cid))
    assert ts2 == ts and cid2 == cid


def test_cursor_rejects_garbage():
    from app.core.responses import ApiError
    from app.services.contacts_service import decode_cursor

    for bad in ("", "not-a-cursor", "2026-01-01T00:00:00+00:00|nope", "a|b|c"):
        try:
            decode_cursor(bad)
            raise AssertionError(f"accepted {bad!r}")
        except ApiError as exc:
            assert exc.code == "ERR_INVALID_CURSOR"


def test_cursor_is_urlsafe():
    from app.services.contacts_service import encode_cursor

    token = encode_cursor(datetime(2026, 1, 1, tzinfo=timezone.utc), uuid.uuid4())
    assert "=" not in token and "+" not in token and "/" not in token


# ---------------------------------------------------------------------------
# Phone normalization (FR-201 dedupe key)
# ---------------------------------------------------------------------------


def test_normalize_phone_table():
    from app.services.contacts_service import normalize_phone

    cases = [
        ("+8801700000000", "+8801700000000"),
        (" +880 1700-0000 ", "+880 1700-0000"),
        ("01712345678", "01712345678"),
        ("", None),
        ("   ", None),
        (None, None),
    ]
    for raw, want in cases:
        assert normalize_phone(raw) == want, raw


def test_normalize_phone_rejects_bad():
    from app.core.responses import ApiError
    from app.services.contacts_service import normalize_phone

    for bad in ("call-084", "০১৭১২৩৪৫৬৭৮", "abc", "+88017", "x" * 30, "12"):
        try:
            normalize_phone(bad)
            raise AssertionError(f"accepted {bad!r}")
        except ApiError as exc:
            assert exc.code == "ERR_PHONE_INVALID", bad


# ---------------------------------------------------------------------------
# Custom-field validation (P2.3, FR-201) — table-driven
# ---------------------------------------------------------------------------


def _defs():
    return [
        {"key": "membership_no", "type": "text", "required": True, "options": None},
        {"key": "orders", "type": "number", "required": False, "options": None},
        {"key": "since", "type": "date", "required": False, "options": None},
        {"key": "tier", "type": "select", "required": False, "options": ["gold", "silver"]},
        {"key": "channels", "type": "multiselect", "required": False, "options": ["wa", "fb"]},
    ]


def test_custom_accepts_valid_values():
    from app.services.contacts_service import validate_custom

    out = validate_custom(
        _defs(),
        "contact",
        {
            "membership_no": "A-1",
            "orders": 3,
            "since": "2026-01-31",
            "tier": "gold",
            "channels": ["wa"],
        },
    )
    assert out["membership_no"] == "A-1" and out["orders"] == 3


def test_custom_none_is_empty():
    from app.services.contacts_service import validate_custom

    try:
        validate_custom(_defs(), "contact", None)
        raise AssertionError("required missing should raise")
    except Exception as exc:
        from app.core.responses import ApiError

        assert isinstance(exc, ApiError) and exc.code == "ERR_CUSTOM_FIELD_REQUIRED"


def test_custom_required_missing_rejected():
    from app.core.responses import ApiError
    from app.services.contacts_service import validate_custom

    for value in ({"orders": 2}, {"membership_no": None}, {"membership_no": ""}):
        try:
            validate_custom(_defs(), "contact", value)
            raise AssertionError(f"accepted {value!r}")
        except ApiError as exc:
            assert exc.code == "ERR_CUSTOM_FIELD_REQUIRED", value


def test_custom_unknown_key_rejected():
    from app.core.responses import ApiError
    from app.services.contacts_service import validate_custom

    try:
        validate_custom(_defs(), "contact", {"membership_no": "x", "nope": 1})
        raise AssertionError("accepted unknown key")
    except ApiError as exc:
        assert exc.code == "ERR_CUSTOM_FIELD_UNKNOWN" and "nope" in exc.message


def test_custom_type_mismatches_rejected():
    from app.core.responses import ApiError
    from app.services.contacts_service import validate_custom

    cases = [
        {"membership_no": "x", "orders": "three"},
        {"membership_no": "x", "orders": True},
        {"membership_no": "x", "since": "31/01/2026"},
        {"membership_no": "x", "tier": "bronze"},
        {"membership_no": "x", "channels": ["wa", "ig"]},
        {"membership_no": "x", "channels": "wa"},
    ]
    for value in cases:
        try:
            validate_custom(_defs(), "contact", value)
            raise AssertionError(f"accepted {value!r}")
        except ApiError as exc:
            assert exc.code == "ERR_CUSTOM_FIELD_INVALID", value


def test_custom_entity_scoping():
    from app.services.contacts_service import validate_custom

    # a contact-only definition must not accept values for company entity
    assert validate_custom([], "company", {}) == {}
    try:
        validate_custom(_defs(), "company", {"membership_no": "x"})
        raise AssertionError("cross-entity key accepted")
    except Exception as exc:
        from app.core.responses import ApiError

        assert isinstance(exc, ApiError) and exc.code == "ERR_CUSTOM_FIELD_UNKNOWN"


def test_field_definition_validation():
    from app.core.responses import ApiError
    from app.services.contacts_service import validate_field_definition

    validate_field_definition("contact", "membership_no", "Membership", "text", None, True)
    for entity, key, _label, ftype, options, code in [
        ("robot", "k", "L", "text", None, "ERR_VALIDATION"),
        ("contact", "k", "L", "tensor", None, "ERR_VALIDATION"),
        ("contact", "Bad Key!", "L", "text", None, "ERR_CUSTOM_FIELD_BAD_KEY"),
        ("contact", "k", "L", "select", None, "ERR_CUSTOM_FIELD_OPTIONS_REQUIRED"),
        ("contact", "k", "L", "multiselect", [], "ERR_CUSTOM_FIELD_OPTIONS_REQUIRED"),
    ]:
        try:
            validate_field_definition(entity, key, "L", ftype, options, False)
            raise AssertionError(f"accepted {entity}/{key}/{ftype}/{options}")
        except ApiError as exc:
            assert exc.code == code, (entity, key, ftype)


# ---------------------------------------------------------------------------
# Bulk action validation (P2.6, FR-206)
# ---------------------------------------------------------------------------


def test_bulk_validation_table():
    from app.core.responses import ApiError
    from app.services.contacts_service import validate_bulk

    cid = str(uuid.uuid4())
    oid = str(uuid.uuid4())
    validate_bulk("assign_owner", [cid], owner_id=oid)
    validate_bulk("tag", [cid], tags=["vip", "wholesale"])
    validate_bulk("delete", [cid, str(uuid.uuid4())])
    try:
        validate_bulk("nuke", [cid])
        raise AssertionError("unknown action accepted")
    except ApiError as exc:
        assert exc.code == "ERR_INVALID_BULK_ACTION"
    for kwargs in (
        {"action": "assign_owner", "ids": [cid]},  # owner_id missing
        {"action": "assign_owner", "ids": [cid], "owner_id": "not-a-uuid"},
        {"action": "tag", "ids": [cid]},  # tags missing
        {"action": "tag", "ids": [cid], "tags": []},
        {"action": "tag", "ids": [cid], "tags": ["  "]},
        {"action": "delete", "ids": []},
        {"action": "delete", "ids": ["x"] * 3},
        {"action": "delete", "ids": [cid] * 501},
    ):
        try:
            rest = {k: v for k, v in kwargs.items() if k not in ("action", "ids")}
            validate_bulk(kwargs["action"], kwargs["ids"], **rest)
            raise AssertionError(f"accepted {kwargs!r}")
        except ApiError as exc:
            assert exc.code == "ERR_INVALID_BULK_ACTION", kwargs


# ---------------------------------------------------------------------------
# Import parsing/mapping (P2.4, FR-203)
# ---------------------------------------------------------------------------


def test_parse_csv_basic():
    from app.services.contacts_service import parse_csv

    columns, rows = parse_csv("name,phone\r\nAlice,+8801700000001\r\nBob,+8801700000002\r\n")
    assert columns == ["name", "phone"]
    assert rows[0] == {"name": "Alice", "phone": "+8801700000001"}
    assert len(rows) == 2


def test_parse_csv_strips_bom_and_keeps_blank_rows():
    from app.services.contacts_service import parse_csv

    text = "﻿name,phone\nAlice,+8801700000001\n\n\nBob,\n"
    columns, rows = parse_csv(text)
    assert columns == ["name", "phone"]
    assert len(rows) == 4  # blank rows kept for 0-silent-loss accounting
    assert rows[1] == {"name": "", "phone": ""}


def test_parse_csv_empty_file_rejected():
    from app.core.responses import ApiError
    from app.services.contacts_service import parse_csv

    for text in ("", "\n", "﻿"):
        try:
            parse_csv(text)
            raise AssertionError("empty accepted")
        except ApiError as exc:
            assert exc.code == "ERR_IMPORT_EMPTY_FILE"


def test_suggest_mapping_aliases():
    from app.services.contacts_service import suggest_mapping

    mapping = suggest_mapping([" Name ", "ফোন নম্বর", "Email", "কোম্পানি", "Bonus"])
    assert mapping == {
        " Name ": "name",
        "ফোন নম্বর": "primary_phone",
        "Email": "email",
        "কোম্পানি": "company",
    }


def test_resolve_mapping_rejects_unknown_targets():
    from app.core.responses import ApiError
    from app.services.contacts_service import resolve_mapping

    try:
        resolve_mapping(["name", "phone"], {"name": "name", "phone": "nope"}, [], "contact")
        raise AssertionError("unknown target accepted")
    except ApiError as exc:
        assert exc.code == "ERR_IMPORT_MAPPING_INVALID"


def test_resolve_mapping_allows_custom_targets():
    from app.services.contacts_service import resolve_mapping

    defs = [{"key": "membership_no", "type": "text", "required": True, "options": None}]
    resolved = resolve_mapping(
        ["Name", "Mem"], {"Name": "name", "Mem": "custom.membership_no"}, defs, "contact"
    )
    assert resolved == {"Name": "name", "Mem": "custom.membership_no"}


def test_resolve_mapping_rejects_conflicting_targets():
    from app.core.responses import ApiError
    from app.services.contacts_service import resolve_mapping

    try:
        resolve_mapping(["a", "b"], {"a": "name", "b": "name"}, [], "contact")
        raise AssertionError("duplicate target accepted")
    except ApiError as exc:
        assert exc.code == "ERR_IMPORT_MAPPING_INVALID"


# ---------------------------------------------------------------------------
# Row classification + accounting (SRS §7: 0 silent losses)
# ---------------------------------------------------------------------------


def _row_outcome(outcomes, n: int):
    return outcomes[n - 1]


def test_classify_rows_basic():
    from app.services.contacts_service import classify_rows

    rows = [
        {"name": "Alice", "phone": "+8801700000001"},
        {"name": "", "phone": "+8801700000002"},
        {"name": "Cara", "phone": "call-084"},
        {"name": "", "phone": ""},
        {"name": "Dup", "phone": "+8801700000001"},
    ]
    mapping = {"name": "name", "phone": "primary_phone"}
    outcomes = classify_rows(rows, mapping, [])
    assert [o.status for o in outcomes] == ["import", "fail", "fail", "skip", "skip"]
    assert outcomes[0].data["primary_phone"] == "+8801700000001"
    codes = {(o.row_number, e["error_code"]) for o in outcomes for e in o.errors}
    assert (2, "ERR_NAME_REQUIRED") in codes
    assert (3, "ERR_PHONE_INVALID") in codes
    assert (4, "ERR_EMPTY_ROW") in codes
    assert (5, "ERR_DUPLICATE_PHONE") in codes


def test_classify_rows_custom_fields():
    from app.services.contacts_service import classify_rows

    defs = [{"key": "tier", "type": "select", "required": True, "options": ["gold"]}]
    mapping = {"name": "name", "tier": "custom.tier"}
    outcomes = classify_rows(
        [
            {"name": "A", "tier": "gold"},
            {"name": "B", "tier": "bronze"},
            {"name": "C", "tier": ""},
        ],
        mapping,
        defs,
    )
    assert outcomes[0].status == "import" and outcomes[0].data["custom"] == {"tier": "gold"}
    assert outcomes[1].status == "fail"
    assert outcomes[1].errors[0]["error_code"] == "ERR_CUSTOM_FIELD_INVALID"
    assert outcomes[2].errors[0]["error_code"] == "ERR_CUSTOM_FIELD_REQUIRED"


def test_classify_rows_tags_split():
    from app.services.contacts_service import classify_rows

    mapping = {"name": "name", "tags": "tags"}
    outcomes = classify_rows([{"name": "A", "tags": "vip; wholesale,,retail"}], mapping, [])
    assert outcomes[0].data["tags"] == ["vip", "wholesale", "retail"]


def test_fold_counts_invariant():
    from app.services.contacts_service import classify_rows, fold_counts

    rows = [{"name": f"n{i}", "phone": f"+880170000000{i:02d}"} for i in range(1, 12)]
    rows.append({"name": "dup", "phone": "+88017000000001"})  # == row 1's phone
    rows.append({"name": "", "phone": ""})
    outcomes = classify_rows(rows, {"name": "name", "phone": "primary_phone"}, [])
    counts = fold_counts(outcomes)
    assert counts["total"] == len(rows)
    assert counts["imported"] + counts["skipped"] + counts["failed"] == counts["total"]
    assert counts["imported"] == 11


# ---------------------------------------------------------------------------
# Template + export CSV (P2.4/P2.5)
# ---------------------------------------------------------------------------


def test_template_csv_headers():
    from app.services.contacts_service import TEMPLATE_HEADERS, template_csv

    text = template_csv()
    assert text.startswith("﻿")  # BOM so Bangla opens cleanly in Excel
    lines = text.strip().splitlines()
    assert lines[0].lstrip("﻿").split(",") == TEMPLATE_HEADERS
    assert "name" in TEMPLATE_HEADERS and "primary_phone" in TEMPLATE_HEADERS


def test_export_csv_renders_rows():
    from app.services.contacts_service import export_csv

    rows = [
        {"name": "আরিফ", "primary_phone": "+8801700000001", "secondary_phone": None,
         "email": None, "company": "ACME", "tags": ["vip", "b2b"], "address": "Dhaka"},
    ]
    text = export_csv(rows)
    assert "আরিফ" in text and "vip; b2b" in text and "ACME" in text
    assert text.startswith("﻿")


def test_export_chunk_cap():
    from app.services.contacts_service import MAX_EXPORT_ROWS

    assert MAX_EXPORT_ROWS == 10000  # NFR-10: ≤10k per request, chunked by cursor


def test_import_row_cap():
    from app.services.contacts_service import MAX_IMPORT_ROWS

    assert MAX_IMPORT_ROWS == 10000


# ---------------------------------------------------------------------------
# Tenant scoping — every query goes through TenantRepository
# ---------------------------------------------------------------------------


def test_service_uses_tenant_repository():
    import inspect

    import app.services.contacts_service as svc

    src = inspect.getsource(svc)
    assert "TenantRepository" in src
    assert "tenant_filter" in src
    # tenant must never come from caller-supplied payloads
    assert "payload[\"tenant_id\"]" not in src and "payload.get(\"tenant_id\")" not in src


def test_clamp_limit():
    from app.services.contacts_service import clamp_limit

    assert clamp_limit(None, 100) == 100
    assert clamp_limit(500, 100) == 100
    assert clamp_limit(3, 100) == 3
