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
