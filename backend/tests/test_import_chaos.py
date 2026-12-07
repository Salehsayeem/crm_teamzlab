"""P4.4 import chaos pack (Half A) — 5 real-world messy BD sheets, SRS §7.

Five fixture builders + 17 tests proving 0 silent losses on the sheets
Bangladeshi sellers actually upload: mixed Bangla/English headers with
whitespace noise, duplicate phones (in-file AND collision with an existing
contact), empty/whitespace rows, formula/date/numeric cells that eat leading
zeros, and the 10k+ export/import boundaries.

Authorities (backend FROZEN — a failing expectation is a finding, never a
weakened assert):
- app/services/contacts_service.py — every expectation cites exact lines.
- Standing merge ruling (owner-approved 2026-12-01): fill-blanks-only,
  MERGED_WITH_EXISTING entries ride import_row_errors with raw_value = existing
  contact id and column_name = comma-joined filled fields, counted in
  imported_rows, NEVER in failed_rows.
- Standing flag carried, NOT covered: merge candidates hit ERR_CONTACT_LIMIT at
  the plan cap although a merge adds no contact (:1386, :1407-1409). Every
  fixture here runs an unlimited-contacts tenant (plan='starter',
  limits_service.py:27) so nothing depends on cap semantics.
Sheet 3 ships CSV-only: parse_csv keeps blank lines (:274-288) but the xlsx
reader cannot count rows the sheet omits entirely (:313-317, ledgered wave-A3
gap) — the gap is documented, not papered over.
Phones use +8801910000001..99 / 017191… / +880195… / +880196… — no collision
with the other suites' +88017000… data.
"""

import csv
import io
import uuid
import zipfile
from datetime import datetime, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.orm import sessionmaker

from app.core.responses import ApiError
from app.core.tenant import tenant_guc_sql
from app.services import contacts_service
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_S = "a4444444-4444-4444-8444-444444444444"
USER_S = "b5555555-5555-4555-8555-555555555555"
TENANT = uuid.UUID(TENANT_S)
USER = uuid.UUID(USER_S)

CANON = ["name", "primary_phone", "secondary_phone", "email", "company", "tags", "address"]


# ---------------------------------------------------------------------------
# Sheet 1 — chaos-1-bn-en-headers.xlsx (+ CSV twin): mangled headers, 8 rows
# ---------------------------------------------------------------------------

S1_COLUMNS = [
    " নাম ",  # leading+trailing spaces
    "Phone Number",
    "মোবাইল  ২",  # double inner space
    "E-mail",
    " কোম্পানি",
    "Tag",  # singular
    "ঠিকানা",
    "Bonus Col",  # unmappable junk
]
# _ALIASES hits for every canonical target (:64-97); Bonus Col drops (:252-253)
S1_TARGETS = [
    "name",
    "primary_phone",
    "secondary_phone",
    "email",
    "company",
    "tags",
    "address",
    None,
]


def _s1_grid() -> list[list[str]]:
    return [
        [
            f"ক্রেতা {i}",
            f"+880191000000{i}",
            f"017191000000{i}",
            f"kretra{i}@mail.test",
            f"দোকান {i}",
            "retail",
            f"ঢাকা {i}",
            "junk",
        ]
        for i in range(1, 9)
    ]


def build_sheet1_xlsx() -> bytes:
    from tests.test_contacts_import import _xlsx  # reused shared-string builder

    return _xlsx(S1_COLUMNS, _s1_grid())


def build_sheet1_csv() -> bytes:
    lines = [",".join(S1_COLUMNS)] + [",".join(row) for row in _s1_grid()]
    return ("\ufeff" + "\r\n".join(lines) + "\r\n").encode("utf-8")  # BOM: :277-278


def test_sheet1_mangled_header_alias_table():
    """Whitespace-mangled Bangla/English headers all resolve (table-driven):
    _norm_header strip→lower→split-join (:248-253) against _ALIASES (:64-97)."""
    for column, target in zip(S1_COLUMNS, S1_TARGETS):
        suggested = contacts_service.suggest_mapping([column])
        assert suggested == ({column: target} if target else {}), column


def test_sheet1_outcome_table_and_csv_parity():
    """PK magic routes to _parse_xlsx (:363-368); the CSV twin must parse to the
    IDENTICAL (columns, rows); classify under the suggested mapping is a full
    8-row import table."""
    columns, rows = contacts_service.parse_import_file(build_sheet1_xlsx())
    csv_columns, csv_rows = contacts_service.parse_import_file(build_sheet1_csv())
    assert (columns, rows) == (csv_columns, csv_rows)
    assert columns == S1_COLUMNS
    assert rows == [dict(zip(S1_COLUMNS, grid)) for grid in _s1_grid()]
    mapping = contacts_service.suggest_mapping(columns)
    assert set(mapping.values()) == set(CANON)
    assert "Bonus Col" not in mapping
    outcomes = contacts_service.classify_rows(rows, mapping, [])
    assert contacts_service.fold_counts(outcomes) == {
        "total": 8,
        "imported": 8,
        "skipped": 0,
        "failed": 0,
    }
    assert [
        (
            o.row_number,
            o.status,
            o.data["name"],
            o.data["primary_phone"],
            o.data["secondary_phone"],
            o.data["email"],
            o.data["company"],
            o.data["tags"],  # split on [;,] (:458-460)
            o.data["address"],
        )
        for o in outcomes
    ] == [
        (
            i,
            "import",
            f"ক্রেতা {i}",
            f"+880191000000{i}",
            f"017191000000{i}",
            f"kretra{i}@mail.test",
            f"দোকান {i}",
            ["retail"],
            f"ঢাকা {i}",
        )
        for i in range(1, 9)
    ]


# ---------------------------------------------------------------------------
# Sheet 2 — chaos-2-duplicates.csv: in-file dup + collision with an existing
# contact, across the skip/merge/error policy matrix
# ---------------------------------------------------------------------------

S2_COLUMNS = ["নাম", "ফোন নম্বর", "ইমেইল", "ঠিকানা"]
S2_MAPPING = {
    "নাম": "name",
    "ফোন নম্বর": "primary_phone",
    "ইমেইল": "email",
    "ঠিকানা": "address",
}
DUP_PHONE = "+8801910000001"  # r1/r2 in-file duplicate pair
COLLIDE_PHONE = "+8801910000099"  # matches the pre-seeded DB contact


def build_sheet2_csv() -> bytes:
    grid = [
        ["First Guy", DUP_PHONE, "", ""],  # r1 new
        ["Second Guy", DUP_PHONE, "second@mail.test", "Gazipur"],  # r2 in-file dup
        ["Collide Guy", COLLIDE_PHONE, "collide@mail.test", "Dhaka"],  # r3 DB collision
        ["Bad", "call-084", "", ""],  # r4 invalid phone
        ["", "+8801910000098", "", ""],  # r5 name missing, valid phone
    ]
    lines = [",".join(S2_COLUMNS)] + [",".join(row) for row in grid]
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


def test_sheet2_policy_matrix_classify():
    """Policy matrix (table-driven, 02_AppFlow §3): skip keeps the classify
    quad; merge passes BOTH dups through as import candidates (:486-488);
    error fails r2 at classify (:490-497). r3 never fails classify — only
    in-file phones enter seen_phones (:414, :499-500)."""
    columns, rows = contacts_service.parse_import_file(build_sheet2_csv())
    assert contacts_service.suggest_mapping(columns) == S2_MAPPING
    cases = [
        ("skip", {"total": 5, "imported": 2, "skipped": 1, "failed": 2}),
        ("merge", {"total": 5, "imported": 3, "skipped": 0, "failed": 2}),
        # classify level: r3 still imports (only run_import's insert collides);
        # the job counts become (5, 1, 0, 4) once its runtime fail folds in
        ("error", {"total": 5, "imported": 2, "skipped": 0, "failed": 3}),
    ]
    for policy, counts in cases:
        outcomes = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate=policy)
        assert contacts_service.fold_counts(outcomes) == counts, policy
    skip = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate="skip")
    merge = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate="merge")
    error = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate="error")
    r2_quad = {
        "row_number": 2,
        "column_name": "ফোন নম্বর",
        "error_code": "ERR_DUPLICATE_PHONE",
        "raw_value": DUP_PHONE,
    }
    assert skip[1].status == "skip" and skip[1].errors == [r2_quad]
    assert error[1].status == "fail" and error[1].errors == [r2_quad]
    assert merge[1].status == "import" and merge[1].errors == []
    assert merge[2].status == "import" and merge[2].errors == []  # r3 passes classify
    assert skip[3].errors[0]["error_code"] == "ERR_PHONE_INVALID"  # r4
    assert skip[4].status == "fail"  # r5
    assert skip[0].status == "import" and error[0].status == "import"


def test_sheet2_dup_error_column_name_conventions():
    """Report-correctness crux: classify-level dup errors carry the SHEET
    column name (col_for :413 with err() :420-426, raise site :490-497) while
    run_import's insert-time IntegrityError swaps in the TARGET name
    "primary_phone" (:1463-1470). The runtime side is pinned in the DB test
    (test_db_sheet2_skip_and_error_policy_matrix)."""
    columns, rows = contacts_service.parse_import_file(build_sheet2_csv())
    assert S2_MAPPING["ফোন নম্বর"] == "primary_phone"  # the name the runtime quad hardcodes
    for policy in ("skip", "error"):
        outcomes = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate=policy)
        e = outcomes[1].errors[0]
        assert (e["row_number"], e["error_code"], e["raw_value"], e["column_name"]) == (
            2,
            "ERR_DUPLICATE_PHONE",
            DUP_PHONE,
            "ফোন নম্বর",
        ), policy
    merge = contacts_service.classify_rows(rows, S2_MAPPING, [], on_duplicate="merge")
    assert [o.errors for o in merge[:3]] == [[], [], []]  # merge defers to the DB half


# ---------------------------------------------------------------------------
# Sheet 3 — chaos-3-empty-rows.csv (CSV MANDATORY): empty/whitespace rows,
# missing/too-long required fields
# ---------------------------------------------------------------------------

S3_COLUMNS = ["নাম", "ফোন", "ঠিকানা"]
S3_MAPPING = {"নাম": "name", "ফোন": "primary_phone", "ঠিকানা": "address"}
NAME_250 = "ল" * 250


def build_sheet3_csv() -> bytes:
    # CSV mandatory: parse_csv keeps blank lines as all-empty dicts (:274-288);
    # the xlsx reader cannot count rows the sheet omits entirely (:313-317)
    return (
        "নাম,ফোন,ঠিকানা\r\n"
        "Clean Guy,+8801910000031,Dhaka\r\n"  # r1 clean
        "\r\n"  # r2 completely blank line
        "   , ,  \r\n"  # r3 whitespace-only
        ",+8801910000034,\r\n"  # r4 empty name, valid phone
        f"{NAME_250},+8801910000035,\r\n"  # r5 name of 250 chars
    ).encode("utf-8")


def _gapped_xlsx() -> bytes:
    """Sheet that OMITS row r=2 entirely (Excel deletes the row element)."""
    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<sheetData>"
        '<row r="1"><c r="A1" t="inlineStr"><is><t>নাম</t></is></c>'
        '<c r="B1" t="inlineStr"><is><t>ফোন</t></is></c></row>'
        '<row r="3"><c r="A3" t="inlineStr"><is><t>Gapped Guy</t></is></c>'
        '<c r="B3" t="inlineStr"><is><t>+8801910000038</t></is></c></row>'
        "</sheetData></worksheet>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    return buf.getvalue()


def test_sheet3_empty_row_accounting():
    """r2/r3 both skip ERR_EMPTY_ROW (all(not str(v).strip()) :438-439); the
    blank lines are KEPT so accounting never loses a line (:274-288)."""
    columns, rows = contacts_service.parse_import_file(build_sheet3_csv())
    assert columns == S3_COLUMNS
    assert len(rows) == 5
    outcomes = contacts_service.classify_rows(rows, S3_MAPPING, [])
    assert contacts_service.fold_counts(outcomes) == {
        "total": 5,
        "imported": 1,
        "skipped": 2,
        "failed": 2,
    }
    assert [(o.row_number, o.status) for o in outcomes] == [
        (1, "import"),
        (2, "skip"),
        (3, "skip"),
        (4, "fail"),
        (5, "fail"),
    ]
    for o in outcomes[1:3]:
        assert o.errors == [
            {
                "row_number": o.row_number,
                "column_name": None,
                "error_code": "ERR_EMPTY_ROW",
                "raw_value": None,
            }
        ]
    # documented wave-A3 gap, cheap assert: a row element the sheet OMITS is
    # not a phantom empty row (:313-317) — CSV is the honest carrier for
    # empty-row chaos; never ship this sheet as xlsx
    gapped_columns, gapped_rows = contacts_service.parse_import_file(_gapped_xlsx())
    assert gapped_columns == ["নাম", "ফোন"]
    assert gapped_rows == [{"নাম": "Gapped Guy", "ফোন": "+8801910000038"}]


def test_sheet3_name_required_and_too_long_quads():
    """Exact raw quads for name-required ("" :444-445) and name-too-long (the
    full oversized string :446-447), with the 200-char boundary pinned."""
    cases = [
        ("", "ERR_NAME_REQUIRED"),
        ("ল" * 200, None),  # exactly 200 imports
        ("ল" * 201, "ERR_NAME_TOO_LONG"),
        (NAME_250, "ERR_NAME_TOO_LONG"),
    ]
    for i, (name_cell, code) in enumerate(cases):
        rows = [{"নাম": name_cell, "ফোন": f"+880191000006{i}", "ঠিকানা": ""}]
        outcomes = contacts_service.classify_rows(rows, S3_MAPPING, [])
        if code is None:
            assert outcomes[0].status == "import" and outcomes[0].errors == [], name_cell
            continue
        assert outcomes[0].status == "fail"
        assert outcomes[0].errors == [
            {
                "row_number": 1,
                "column_name": "নাম",
                "error_code": code,
                "raw_value": name_cell,
            }
        ], code


VIP_DEFS = [
    {
        "entity": "contact",
        "key": "vip_tier",
        "label": "VIP টিয়ার",
        "type": "text",
        "options": None,
        "required": True,
        "position": 0,
    }
]


def test_sheet3_required_custom_field_subcase():
    """Defs injected (table-driven): a row lacking a required contact custom
    field fails ERR_CUSTOM_FIELD_REQUIRED with column_name=None — target
    custom.vip_tier is absent from col_for (:479-481 with err() :420-426)."""
    rows = [{"নাম": "Clean Guy", "ফোন": "+8801910000064", "ঠিকানা": ""}]
    cases = [
        ([], "import", []),
        (
            VIP_DEFS,
            "fail",
            [
                {
                    "row_number": 1,
                    "column_name": None,
                    "error_code": "ERR_CUSTOM_FIELD_REQUIRED",
                    "raw_value": None,
                }
            ],
        ),
    ]
    for defs, status, errors in cases:
        outcomes = contacts_service.classify_rows(rows, S3_MAPPING, defs)
        assert outcomes[0].status == status and outcomes[0].errors == errors, defs
        counts = contacts_service.fold_counts(outcomes)
        assert counts["total"] == counts["imported"] + counts["skipped"] + counts["failed"]


# ---------------------------------------------------------------------------
# Sheet 4 — chaos-4-formulas.xlsx: hand-built <f>/date/numeric cell XML
# ---------------------------------------------------------------------------

_S4_SST = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    "<si><t>name</t></si>"  # 0
    "<si><t>phone</t></si>"  # 1
    "<si><t>+8801910000041</t></si>"  # 2
    "<si><t>+8801910000042</t></si>"  # 3
    "<si><t>Date Guy</t></si>"  # 4
    "<si><t>Numeric Guy</t></si>"  # 5
    "<si><t>Shared Guy</t></si>"  # 6
    "<si><t>0171910000045</t></si>"  # 7
    "</sst>"
)

_S4_SHEET = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    "<sheetData>"
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
    # data r1: formula WITH cached value — t="str" falls through to <v> (:296-309)
    '<row r="2"><c r="A2" t="str"><f>CONCAT("Md. ","Rahim")</f><v>Md. Rahim</v></c>'
    '<c r="B2" t="s"><v>2</v></c></row>'
    # data r2: formula WITHOUT cached <v> → "" (:303-305)
    '<row r="3"><c r="A3" t="str"><f>CONCAT("Md. ","Karim")</f></c>'
    '<c r="B3" t="s"><v>3</v></c></row>'
    # data r3: REAL Excel date cell (no t) — serial 45429 arrives as text
    '<row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>45429</v></c></row>'
    # data r4: numeric phone cell — leading zero GONE (precedent :442)
    '<row r="5"><c r="A5" t="s"><v>5</v></c><c r="B5"><v>8801910000044</v></c></row>'
    # data r5: shared-string phone — leading zero PRESERVED (:129-135 never rewrites)
    '<row r="6"><c r="A6" t="s"><v>6</v></c><c r="B6" t="s"><v>7</v></c></row>'
    "</sheetData></worksheet>"
)


def build_sheet4_xlsx() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("xl/sharedStrings.xml", _S4_SST)
        z.writestr("xl/worksheets/sheet1.xml", _S4_SHEET)
    return buf.getvalue()


S4_MAPPING = {"name": "name", "phone": "primary_phone"}


def test_sheet4_formula_sheet_full_table():
    """Degradation-not-crash (:296-299): the formula/date/numeric sheet parses
    to a full 5-row outcome table — 3 imports, 2 exact-quads failures."""
    columns, rows = contacts_service.parse_import_file(build_sheet4_xlsx())
    assert columns == ["name", "phone"]
    assert rows == [
        {"name": "Md. Rahim", "phone": "+8801910000041"},  # cached text wins
        {"name": "", "phone": "+8801910000042"},  # uncached formula → ""
        {"name": "Date Guy", "phone": "45429"},  # date serial as text
        {"name": "Numeric Guy", "phone": "8801910000044"},
        {"name": "Shared Guy", "phone": "0171910000045"},
    ]
    outcomes = contacts_service.classify_rows(rows, S4_MAPPING, [])
    assert contacts_service.fold_counts(outcomes) == {
        "total": 5,
        "imported": 3,
        "skipped": 0,
        "failed": 2,
    }
    assert [(o.row_number, o.status) for o in outcomes] == [
        (1, "import"),
        (2, "fail"),
        (3, "fail"),
        (4, "import"),
        (5, "import"),
    ]
    assert outcomes[1].errors == [
        {
            "row_number": 2,
            "column_name": "name",
            "error_code": "ERR_NAME_REQUIRED",
            "raw_value": "",
        }
    ]
    assert outcomes[2].errors == [
        {
            "row_number": 3,
            "column_name": "phone",
            "error_code": "ERR_PHONE_INVALID",
            "raw_value": "45429",
        }
    ]


def test_sheet4_uncached_formula_reads_empty():
    """A formula cell without cached <v> degrades to "" (:303-305) → the row
    fails ERR_NAME_REQUIRED, never the parser."""
    _columns, rows = contacts_service.parse_import_file(build_sheet4_xlsx())
    assert rows[1]["name"] == ""
    outcome = contacts_service.classify_rows(rows, S4_MAPPING, [])[1]  # sheet row 2
    assert outcome.status == "fail"
    e = outcome.errors[0]
    assert (e["row_number"], e["error_code"], e["raw_value"], e["column_name"]) == (
        2,
        "ERR_NAME_REQUIRED",
        "",
        "name",
    )


def test_sheet4_excel_date_serial_is_junk_phone():
    """Excel dates land as serial numbers: <v>45429</v> arrives as text
    "45429", 5 digits < the 6-digit floor (:129-135) → ERR_PHONE_INVALID."""
    _columns, rows = contacts_service.parse_import_file(build_sheet4_xlsx())
    assert rows[2]["phone"] == "45429"
    outcome = contacts_service.classify_rows(rows, S4_MAPPING, [])[2]  # sheet row 3
    assert outcome.status == "fail"
    e = outcome.errors[0]
    assert (e["row_number"], e["error_code"], e["raw_value"], e["column_name"]) == (
        3,
        "ERR_PHONE_INVALID",
        "45429",
        "phone",
    )


def test_sheet4_leading_zero_text_vs_numeric():
    """Numeric cell → text "8801910000044" (leading zero GONE, precedent
    test_contacts_import.py:442); shared string "0171910000045" → leading zero
    PRESERVED — normalize_phone only charset/digit-checks, never rewrites
    (:129-135)."""
    _columns, rows = contacts_service.parse_import_file(build_sheet4_xlsx())
    outcomes = contacts_service.classify_rows(rows[3:5], S4_MAPPING, [])
    assert [o.status for o in outcomes] == ["import", "import"]
    assert [o.errors for o in outcomes] == [[], []]
    assert [o.data["primary_phone"] for o in outcomes] == [
        "8801910000044",
        "0171910000045",
    ]


# ---------------------------------------------------------------------------
# DB half — R-P06 fixtures (fresh tenant where data is bulky; plan='starter'
# everywhere so no fixture depends on the ERR_CONTACT_LIMIT-at-cap flag)
# ---------------------------------------------------------------------------


@pytest.fixture()
def chaos_seeded(pg_engines, migrated_db):  # noqa: F811
    """Unlimited-contacts tenant (plan='starter', limits :27) + owner user."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name, plan) VALUES (:t, 'Chaos', 'starter')"),
            {"t": TENANT_S},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801990000044')"),
            {"u": USER_S},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'owner')"
            ),
            {"t": TENANT_S, "u": USER_S},
        )
    yield admin
    with admin.begin() as conn:
        for table in (
            "import_row_errors",
            "import_jobs",
            "contacts",
            "companies",
            "custom_fields",
            "audit_logs",
            "user_memberships",
            "users",
            "workspaces",
        ):
            conn.execute(text(f"DELETE FROM {table}"))


@pytest.fixture()
def chaos_in_tx(pg_engines):  # noqa: F811
    """in_tx(tid, body): runs async body(session) in one transaction with
    app.tenant_id SET LOCAL — the same contract as tenant_session (:352-375
    precedent)."""
    _admin, app_engine = pg_engines
    url = app_engine.url.render_as_string(hide_password=False)
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    engine = create_async_engine(url)

    def in_tx(tid, body):
        import asyncio

        async def scenario():
            maker = async_sessionmaker(engine, expire_on_commit=False)
            async with maker() as session:
                async with session.begin():
                    await session.execute(text(tenant_guc_sql(uuid.UUID(str(tid)))))
                    return await body(session)

        return asyncio.run(scenario())

    yield in_tx
    import asyncio

    asyncio.run(engine.dispose())


def _seed_job(admin, job_id: uuid.UUID, total: int) -> None:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_jobs (id, tenant_id, created_by, entity, status, "
                "total_rows, mapping) VALUES (:j, :t, :u, 'contact', 'pending', :n, "
                "CAST(:m AS jsonb))"
            ),
            {
                "j": str(job_id),
                "t": TENANT_S,
                "u": USER_S,
                "n": total,
                "m": '{"columns": [], "map": {}}',
            },
        )


def _seed_collision(admin, job_id: uuid.UUID, existing_id: uuid.UUID) -> None:
    """Pending job + the pre-existing contact r3 collides with (blank
    email/address so the merge has blanks to fill — :831-852 pattern)."""
    _seed_job(admin, job_id, 5)
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'Existing Co', :p, :u)"
            ),
            {"i": str(existing_id), "t": TENANT_S, "p": COLLIDE_PHONE, "u": USER_S},
        )


def _run_import(app_engine, job_id: uuid.UUID, rows, mapping, policy: str = "skip") -> None:
    sync_maker = sessionmaker(bind=app_engine, expire_on_commit=False)
    with sync_maker() as session:
        with session.begin():
            session.execute(text(tenant_guc_sql(TENANT)))
            contacts_service.run_import(
                session, TENANT, job_id, rows, mapping, USER, on_duplicate=policy
            )


def _error_quads(admin, job_id: uuid.UUID) -> list[tuple]:
    with admin.connect() as conn:
        return [
            (r.row_number, r.error_code, r.raw_value, r.column_name)
            for r in conn.execute(
                text(
                    "SELECT row_number, error_code, raw_value, column_name "
                    "FROM import_row_errors WHERE import_job_id = :j ORDER BY row_number"
                ),
                {"j": str(job_id)},
            ).fetchall()
        ]


def _job_counts(admin, job_id: uuid.UUID):
    with admin.connect() as conn:
        return conn.execute(
            text(
                "SELECT total_rows, imported_rows, skipped_rows, failed_rows "
                "FROM import_jobs WHERE id = :j"
            ),
            {"j": str(job_id)},
        ).one()


def test_db_sheet2_merge_fills_blanks_and_counts(pg_engines, chaos_seeded):  # noqa: F811
    """merge: r2 AND r3 fill-blanks merge (:1303-1349) → counts (5, 3, 0, 2) —
    merged rows count in imported_rows (:1477 subtracts only runtime_fails) and
    NOT in failed_rows; 2 MERGED_WITH_EXISTING quads (raw = existing contact id,
    column = comma-joined filled fields :1459-1462); names never overwritten
    (:1330); 0 silent losses: every row accounted."""
    admin, app_engine = pg_engines
    job_id = uuid.uuid4()
    existing_id = uuid.uuid4()
    _seed_collision(admin, job_id, existing_id)
    columns, rows = contacts_service.parse_import_file(build_sheet2_csv())
    _run_import(app_engine, job_id, rows, contacts_service.suggest_mapping(columns), "merge")

    with admin.connect() as conn:
        total, imported, skipped, failed = tuple(_job_counts(admin, job_id))
        assert (total, imported, skipped, failed) == (5, 3, 0, 2)
        assert total == imported + skipped + failed  # 0 silent losses
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 2
        existing = conn.execute(
            text("SELECT name, email, address FROM contacts WHERE id = :i"),
            {"i": str(existing_id)},
        ).one()
        assert existing.name == "Existing Co"  # never overwritten (:1330)
        assert existing.email == "collide@mail.test"  # fill-blanks only (:1332-1339)
        assert existing.address == "Dhaka"
        first = conn.execute(
            text("SELECT id, name, email, address FROM contacts WHERE primary_phone = :p"),
            {"p": DUP_PHONE},
        ).one()
        assert first.name == "First Guy"  # r1 inserted, r2 merged INTO it
        assert first.email == "second@mail.test"
        assert first.address == "Gazipur"
    assert _error_quads(admin, job_id) == [
        (2, "MERGED_WITH_EXISTING", str(first.id), "email,address"),
        (3, "MERGED_WITH_EXISTING", str(existing_id), "email,address"),
        (4, "ERR_PHONE_INVALID", "call-084", "ফোন নম্বর"),
        (5, "ERR_NAME_REQUIRED", "", "নাম"),
    ]


def test_db_sheet2_skip_and_error_policy_matrix(pg_engines, chaos_seeded):  # noqa: F811
    """skip: r3 runtime-fails at insert → (5, 1, 1, 3). error: r2 classify-fails
    AND r3 runtime-fails → (5, 1, 0, 4). The column_name asymmetry is the crux:
    r2 (classify :490-497) carries the SHEET column "ফোন নম্বর"; r3 (runtime
    :1463-1470) carries the TARGET name "primary_phone"."""
    admin, app_engine = pg_engines
    columns, rows = contacts_service.parse_import_file(build_sheet2_csv())
    mapping = contacts_service.suggest_mapping(columns)
    cases = [
        ("skip", (5, 1, 1, 3)),
        ("error", (5, 1, 0, 4)),
    ]
    for policy, expected in cases:
        job_id = uuid.uuid4()
        existing_id = uuid.uuid4()
        _seed_collision(admin, job_id, existing_id)
        _run_import(app_engine, job_id, rows, mapping, policy)
        total, imported, skipped, failed = tuple(_job_counts(admin, job_id))
        assert (total, imported, skipped, failed) == expected, policy
        assert total == imported + skipped + failed  # 0 silent losses
        with admin.connect() as conn:
            n = conn.execute(text("SELECT count(*) FROM contacts")).scalar()
        assert int(n) == 2  # seeded Existing Co + r1 only; r2/r3 never insert
        assert _error_quads(admin, job_id) == [
            (2, "ERR_DUPLICATE_PHONE", DUP_PHONE, "ফোন নম্বর"),
            (3, "ERR_DUPLICATE_PHONE", COLLIDE_PHONE, "primary_phone"),
            (4, "ERR_PHONE_INVALID", "call-084", "ফোন নম্বর"),
            (5, "ERR_NAME_REQUIRED", "", "নাম"),
        ], policy
        with admin.begin() as conn:  # clean slate for the next policy case
            for table in ("import_row_errors", "import_jobs", "contacts"):
                conn.execute(text(f"DELETE FROM {table}"))


def test_db_sheet3_skips_persist_errors(pg_engines, chaos_seeded):  # noqa: F811
    """Skips persist errors too — every non-import outcome flushes to
    import_row_errors (:1400-1405): ERR_EMPTY_ROW rows land with
    raw_value=None, column_name=None; counts (5, 1, 2, 2); 0 silent losses."""
    admin, app_engine = pg_engines
    job_id = uuid.uuid4()
    _seed_job(admin, job_id, 5)
    columns, rows = contacts_service.parse_import_file(build_sheet3_csv())
    _run_import(app_engine, job_id, rows, S3_MAPPING)

    total, imported, skipped, failed = tuple(_job_counts(admin, job_id))
    assert (total, imported, skipped, failed) == (5, 1, 2, 2)
    assert total == imported + skipped + failed  # 0 silent losses
    with admin.connect() as conn:
        n = conn.execute(text("SELECT count(*) FROM contacts")).scalar()
    assert int(n) == 1  # r1 only
    assert _error_quads(admin, job_id) == [
        (2, "ERR_EMPTY_ROW", None, None),
        (3, "ERR_EMPTY_ROW", None, None),
        (4, "ERR_NAME_REQUIRED", "", "নাম"),
        (5, "ERR_NAME_TOO_LONG", NAME_250, "নাম"),
    ]


MONSTER_N = 10_005
MONSTER_TS = datetime(2026, 12, 1, 6, 0, 0, tzinfo=timezone.utc)
# own user id — the monster test never uses chaos_seeded, and a shared row
# would collide with it (fresh tenant per test where data is bulky)
MONSTER_USER_S = "c6666666-6666-4666-8666-666666666666"


def _parse_export(csv_text: str) -> tuple[int, list[list[str]]]:
    rows = list(csv.reader(io.StringIO(csv_text.removeprefix("\ufeff"))))
    headers = [r for r in rows if r[:2] == ["name", "primary_phone"]]
    data = [r for r in rows if r and r[:2] != ["name", "primary_phone"]]
    return len(headers), data


def test_db_sheet5_export_roundtrip_10005(pg_engines, chaos_in_tx):  # noqa: F811
    """10,005-row monster: chain export_page(limit=10000) → 10,000 + cursor →
    5 + None; 2 header lines (each chunk re-writes the header — FE
    concatenation contract); zero duplicate phones; phone set EQUALS the seed;
    row-by-row (name, phone) fidelity, not SHA; clamp at MAX_EXPORT_ROWS
    (:49, :773-778); termination (:769-771)."""
    admin, _app = pg_engines
    tenant = uuid.uuid4()
    tenant_s = str(tenant)
    expected = {f"+880195{n:07d}": f"Monster {n}" for n in range(1, MONSTER_N + 1)}
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name, plan) VALUES (:t, 'Monster', 'starter')"),
            {"t": tenant_s},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801990000044') "
                "ON CONFLICT DO NOTHING"
            ),
            {"u": MONSTER_USER_S},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'owner') ON CONFLICT DO NOTHING"
            ),
            {"t": tenant_s, "u": MONSTER_USER_S},
        )
        # ONE bulk INSERT (admin engine — direct DB seed bypasses plan caps):
        # a single statement ⇒ identical created_at, forcing the cursor's
        # id-tiebreak branch (and_(created_at == ts, id < rid) :758-768)
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by, "
                "created_at, updated_at) SELECT gen_random_uuid(), :t, 'Monster ' || g, "
                "'+880195' || lpad(g::text, 7, '0'), :u, :ts, :ts FROM generate_series(1, :n) g"
            ),
            {"t": tenant_s, "u": MONSTER_USER_S, "ts": MONSTER_TS, "n": MONSTER_N},
        )

    async def body(session):
        csv1, cursor1 = await contacts_service.export_page(session, tenant, limit=10000)
        headers1, rows1 = _parse_export(csv1)
        assert headers1 == 1
        assert len(rows1) == 10000 and cursor1 is not None
        csv2, cursor2 = await contacts_service.export_page(
            session, tenant, limit=10000, cursor=cursor1
        )
        headers2, rows2 = _parse_export(csv2)
        assert headers2 == 1  # each chunk re-writes the header
        assert len(rows2) == 5
        assert cursor2 is None  # termination: cursor only when the page is full
        data = rows1 + rows2
        assert len(data) == MONSTER_N
        phones = [r[1] for r in data]
        assert len(set(phones)) == MONSTER_N  # zero duplicates across the chain
        assert set(phones) == set(expected)
        assert {r[1]: r[0] for r in data} == expected  # row-by-row fidelity
        # page2 is non-empty while ALL rows share one created_at — only the
        # id-tiebreak branch can match those 5 rows; `created_at < ts` alone
        # would return 0 and any cursor bug would duplicate or drop rows
        csv3, cursor3 = await contacts_service.export_page(session, tenant, limit=20000)
        headers3, rows3 = _parse_export(csv3)
        assert headers3 == 1 and len(rows3) == 10000  # clamp_limit (:773-778)
        assert cursor3 is not None  # clamped page is full → still chains

    chaos_in_tx(tenant_s, body)
    assert contacts_service.clamp_limit(20000, contacts_service.MAX_EXPORT_ROWS) == 10000
    with admin.begin() as conn:
        for table in ("audit_logs", "contacts", "user_memberships"):
            conn.execute(text(f"DELETE FROM {table} WHERE tenant_id = :t"), {"t": tenant_s})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": MONSTER_USER_S})
        conn.execute(text("DELETE FROM workspaces WHERE id = :t"), {"t": tenant_s})


def _ceiling_csv(n: int) -> bytes:
    lines = ["name,phone"] + [f"Ceiling {k},+880196{k:07d}" for k in range(1, n + 1)]
    return ("\r\n".join(lines) + "\r\n").encode("utf-8")


def test_db_sheet5_import_ceiling_10k(pg_engines, chaos_seeded, chaos_in_tx, monkeypatch):  # noqa: F811
    """Import ceiling mirror: 10,001 rows → ERR_IMPORT_TOO_LARGE 400
    (:1165-1166, MAX_IMPORT_ROWS :50); 10,000 exact → ACCEPTED (status
    "pending", total_rows == 10000) — boundary asserted at create only, no
    10k-row run."""
    admin, _app = pg_engines
    monkeypatch.setattr(contacts_service, "schedule_dispatch", lambda *a, **kw: None)
    mapping = {"name": "name", "phone": "primary_phone"}

    async def too_large(session):
        with pytest.raises(ApiError) as ei:
            await contacts_service.create_import(
                session, TENANT, USER, "chaos-ceiling.csv", _ceiling_csv(10001), "contact", mapping
            )
        assert (ei.value.code, ei.value.status) == ("ERR_IMPORT_TOO_LARGE", 400)

    async def accepted(session):
        body = await contacts_service.create_import(
            session, TENANT, USER, "chaos-ceiling.csv", _ceiling_csv(10000), "contact", mapping
        )
        assert body["status"] == "pending"
        assert body["total_rows"] == 10000
        assert body["validity"]["total_rows"] == 10000
        assert body["validity"]["valid"] == 10000
        return body["job_id"]

    chaos_in_tx(TENANT, too_large)
    job_id = chaos_in_tx(TENANT, accepted)
    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT status, total_rows FROM import_jobs WHERE id = :j"),
            {"j": job_id},
        ).one()
        assert (row.status, row.total_rows) == ("pending", 10000)


def test_db_error_report_1000_cap_and_ordering(pg_engines, chaos_seeded, chaos_in_tx):  # noqa: F811
    """Boundary hardening: 1,005 seeded import_row_errors rows →
    list_import_errors returns EXACTLY 1000 (.limit(1000) :1270-1271), strictly
    ordered by row_number (:1270), quads intact."""
    admin, _app = pg_engines
    job_id = uuid.uuid4()
    _seed_job(admin, job_id, 1005)
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_row_errors (id, tenant_id, import_job_id, row_number, "
                "column_name, error_code, raw_value) SELECT gen_random_uuid(), :t, :j, g, "
                "CASE WHEN g % 2 = 1 THEN 'ফোন নম্বর' ELSE 'নাম' END, "
                "CASE WHEN g % 2 = 1 THEN 'ERR_PHONE_INVALID' ELSE 'ERR_NAME_TOO_LONG' END, "
                "'raw-' || g FROM generate_series(1, 1005) g"
            ),
            {"t": TENANT_S, "j": str(job_id)},
        )

    async def body(session):
        return await contacts_service.list_import_errors(session, TENANT, job_id)

    entries = chaos_in_tx(TENANT, body)
    assert len(entries) == 1000
    assert [e["row_number"] for e in entries] == list(range(1, 1001))
    for e, n in zip(entries, range(1, 1001)):
        assert e == {
            "row_number": n,
            "column_name": "ফোন নম্বর" if n % 2 else "নাম",
            "error_code": "ERR_PHONE_INVALID" if n % 2 else "ERR_NAME_TOO_LONG",
            "raw_value": f"raw-{n}",
        }
