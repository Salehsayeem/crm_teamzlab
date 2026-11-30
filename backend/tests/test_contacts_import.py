"""P2.4 import — chaos-file test: messy 500-row BD-style sheet (SRS §7).

Pure core only (parse → map → classify → fold); DB writes are CI-proven in
test_contacts_api.py. The invariant under test: 0 silent losses — every row
is accounted exactly once and every non-imported row carries row-level errors.
"""

HEADERS = ["নাম ", "ফোন নম্বর", "মোবাইল ২", "Email", " কোম্পানি", "ট্যাগস", "ঠিকানা", "Bonus"]

CANON = ["name", "primary_phone", "secondary_phone", "email", "company", "tags", "address"]


def _valid_phone(i: int) -> str:
    return f"+88017{i:08d}"


def _chaos_sheet() -> str:
    """500 data rows, CRLF, BOM, trailing commas, mixed mess patterns."""
    lines = ["﻿" + ",".join(HEADERS) + ",Extra"]
    for i in range(1, 501):
        if i % 50 == 0:  # fully blank row (seller left it empty in Excel)
            lines.append(",")
        elif i % 15 == 0:  # junk in the phone column
            lines.append(f"Contact {i},call-084,,,Shop {i},vip,Dhaka,junk")
        elif i % 10 == 0:  # no name (FB-lead style, phone only)
            lines.append(f",{_valid_phone(i)},,,Shop {i},,Gazipur,")
        elif i % 25 == 0:  # duplicate of the previous row's phone
            lines.append(f"Contact {i},{_valid_phone(i - 1)},,,Shop {i},,Dhaka,")
        else:  # clean BD customer
            lines.append(f"Contact {i},{_valid_phone(i)},,c{i}@mail.test,Shop {i},retail,Sylhet,")
    return "\r\n".join(lines) + "\r\n"


def _mapping() -> dict[str, str]:
    return dict(zip(HEADERS, CANON))


def test_chaos_sheet_fully_accounted():
    from app.services.contacts_service import classify_rows, fold_counts, parse_csv

    columns, rows = parse_csv(_chaos_sheet())
    assert len(rows) == 500
    assert columns == HEADERS + ["Extra"]  # BOM stripped, extra column preserved

    outcomes = classify_rows(rows, _mapping(), [])
    counts = fold_counts(outcomes)
    assert counts["total"] == 500
    assert counts["imported"] + counts["skipped"] + counts["failed"] == 500
    # 426 clean rows; 30 bad phones; 27 missing names; 7 in-file dupes; 10 blanks
    assert counts == {"total": 500, "imported": 426, "skipped": 17, "failed": 57}


def test_chaos_no_silent_losses():
    from app.services.contacts_service import classify_rows, parse_csv

    columns, rows = parse_csv(_chaos_sheet())
    outcomes = classify_rows(rows, _mapping(), [])
    assert [o.row_number for o in outcomes] == list(range(1, 501))
    for o in outcomes:
        if o.status != "import":
            assert o.errors, f"row {o.row_number} dropped without an error entry"
            for e in o.errors:
                assert e["row_number"] == o.row_number
                assert e["error_code"]
                assert e["column_name"] in HEADERS or e["column_name"] is None


def test_chaos_spot_checks():
    from app.services.contacts_service import classify_rows, parse_csv

    columns, rows = parse_csv(_chaos_sheet())
    outcomes = classify_rows(rows, _mapping(), [])

    clean = outcomes[0]  # row 1
    assert clean.status == "import"
    assert clean.data["name"] == "Contact 1"
    assert clean.data["primary_phone"] == "+8801700000001"
    assert clean.data["email"] == "c1@mail.test"
    assert clean.data["tags"] == ["retail"]
    assert clean.data["company"] == "Shop 1"

    assert outcomes[9].status == "fail"  # row 10: phone-only lead
    assert outcomes[9].errors[0]["error_code"] == "ERR_NAME_REQUIRED"
    assert outcomes[9].data["primary_phone"] == "+8801700000010"

    assert outcomes[14].status == "fail"  # row 15: junk phone
    err = outcomes[14].errors[0]
    assert err["error_code"] == "ERR_PHONE_INVALID"
    assert err["raw_value"] == "call-084"
    assert err["column_name"] == HEADERS[1]

    assert outcomes[24].status == "skip"  # row 25: in-file duplicate phone
    assert outcomes[24].errors[0]["error_code"] == "ERR_DUPLICATE_PHONE"

    assert outcomes[49].status == "skip"  # row 50: blank row
    assert outcomes[49].errors[0]["error_code"] == "ERR_EMPTY_ROW"


def test_chaos_messy_headers_suggest_mapping():
    from app.services.contacts_service import suggest_mapping

    suggested = suggest_mapping(HEADERS)
    assert set(suggested.values()) == set(CANON)  # all 7 canonical fields found
    assert "Bonus" not in suggested  # unmappable junk column left out


def test_chaos_phone_only_lead_data_shape():
    # phone-only rows carry everything needed to still become a contact (FR-203)
    from app.services.contacts_service import classify_rows

    outcomes = classify_rows(
        [{"name": "", "phone": "+8801700000099"}], {"name": "name", "phone": "primary_phone"}, []
    )
    # name-less rows fail loudly (no silent partials); importer can retry with fixes
    assert outcomes[0].status == "fail"


# ---------------------------------------------------------------------------
# Wave A3: dedupe choice (02_AppFlow §3) + per-row-validity preview + xlsx template
# ---------------------------------------------------------------------------


def _dup_sheet_rows() -> list[dict[str, str]]:
    return [
        {"name": "First", "phone": "+8801700000500"},
        {"name": "Second", "phone": "+8801700000500"},  # in-file duplicate
        {"name": "Unmapped Extra", "phone": "call-084"},  # invalid phone
        {"name": "", "phone": "+8801700000600"},  # missing name
    ]


def _dup_mapping() -> dict[str, str]:
    return {"name": "name", "phone": "primary_phone"}


def test_dedupe_policy_skip_vs_error():
    # 02_AppFlow §3 step 1 "dedupe choices (skip/merge)": skip = default and
    # keeps the P2.4 accounting; error FAILS the row (counts as failed) while
    # the ERR_DUPLICATE_PHONE code stays stable. merge is BLOCKED (doc names
    # the choice but defines no merge semantics — wave-A3 report).
    from app.services.contacts_service import classify_rows, fold_counts

    skip = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], dedupe="skip")
    fail = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], dedupe="error")

    assert fold_counts(skip) == {"total": 4, "imported": 1, "skipped": 1, "failed": 2}
    assert fold_counts(fail) == {"total": 4, "imported": 1, "skipped": 0, "failed": 3}

    dupe_skip = skip[1]
    assert dupe_skip.status == "skip"
    assert dupe_skip.errors[0]["error_code"] == "ERR_DUPLICATE_PHONE"
    assert dupe_skip.errors[0]["column_name"] == "phone"

    dupe_fail = fail[1]
    assert dupe_fail.status == "fail"
    assert dupe_fail.errors[0]["error_code"] == "ERR_DUPLICATE_PHONE"


def test_dedupe_skip_is_the_default():
    from app.services.contacts_service import classify_rows, fold_counts

    outcomes = classify_rows(_dup_sheet_rows(), _dup_mapping(), [])
    assert fold_counts(outcomes) == {"total": 4, "imported": 1, "skipped": 1, "failed": 2}


def test_dedupe_unknown_policy_rejected():
    import pytest

    from app.core.responses import ApiError
    from app.services.contacts_service import classify_rows

    with pytest.raises(ApiError) as exc:
        classify_rows(_dup_sheet_rows(), _dup_mapping(), [], dedupe="merge")
    assert exc.value.code == "ERR_VALIDATION"


def test_preview_validity_counts_codes_and_dedupe():
    from app.services.contacts_service import preview_validity

    body = preview_validity(_dup_sheet_rows(), _dup_mapping(), [], dedupe="error")
    assert body["total_rows"] == 4
    assert body["valid"] == 1
    assert body["invalid"] == 3
    assert body["dedupe"] == "error"
    codes = {e["error_code"] for e in body["errors"]}
    assert codes == {"ERR_DUPLICATE_PHONE", "ERR_PHONE_INVALID", "ERR_NAME_REQUIRED"}
    dupe = next(e for e in body["errors"] if e["error_code"] == "ERR_DUPLICATE_PHONE")
    assert dupe["row_number"] == 2 and dupe["column_name"] == "phone"
    assert dupe["raw_value"] == "+8801700000500"


def test_preview_validity_sample_bound_honored():
    from app.services.contacts_service import PREVIEW_ERROR_SAMPLE, preview_validity

    rows = [{"name": f"R{i}", "phone": "junk"} for i in range(100)]
    body = preview_validity(rows, {"name": "name", "phone": "primary_phone"}, [])
    assert body["invalid"] == 100
    assert len(body["errors"]) == PREVIEW_ERROR_SAMPLE
    assert body["errors_truncated"] is True
    assert [e["row_number"] for e in body["errors"]] == list(range(1, PREVIEW_ERROR_SAMPLE + 1))


def test_preview_validity_all_valid_has_no_truncation():
    from app.services.contacts_service import preview_validity

    rows = [{"name": f"R{i}", "phone": f"+88017000070{i:02d}"} for i in range(3)]
    body = preview_validity(rows, {"name": "name", "phone": "primary_phone"}, [])
    assert body == {
        "total_rows": 3,
        "valid": 3,
        "invalid": 0,
        "errors": [],
        "errors_truncated": False,
        "dedupe": "skip",
    }


def test_template_xlsx_zip_contract():
    import io
    import zipfile

    from app.services.contacts_service import TEMPLATE_HEADERS, template_xlsx

    raw = template_xlsx()
    assert raw[:2] == b"PK"  # zip magic — Excel/Sheets open it
    z = zipfile.ZipFile(io.BytesIO(raw))
    assert z.testzip() is None
    assert set(z.namelist()) == {
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
        "xl/worksheets/sheet1.xml",
    }
    sheet = z.read("xl/worksheets/sheet1.xml").decode("utf-8")
    for header in TEMPLATE_HEADERS:
        assert f"<t>{header}</t>" in sheet
    assert "<sheetData>" in sheet
