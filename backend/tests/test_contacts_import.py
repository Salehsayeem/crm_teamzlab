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
# Wave A3: on_duplicate policy (02_AppFlow §3) + per-row-validity preview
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


def test_on_duplicate_policy_matrix():
    # 02_AppFlow §3 step 1 "dedupe choices (skip/merge)". skip = default and
    # keeps the P2.4 accounting; error FAILS the row (ERR_DUPLICATE_PHONE
    # stays, accounting moves skipped -> failed); merge passes the duplicate
    # through as an import candidate — the fill-blanks merge happens against
    # the DB row at insert time (controller ruling, wave-A3 fix round), so
    # classify-level counts treat it as valid.
    from app.services.contacts_service import classify_rows, fold_counts

    cases = [
        ("skip", {"total": 4, "imported": 1, "skipped": 1, "failed": 2}),
        ("merge", {"total": 4, "imported": 2, "skipped": 0, "failed": 2}),
        ("error", {"total": 4, "imported": 1, "skipped": 0, "failed": 3}),
    ]
    for policy, expected in cases:
        outcomes = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate=policy)
        assert fold_counts(outcomes) == expected, policy

    skip = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="skip")
    assert skip[1].status == "skip"
    assert skip[1].errors[0]["error_code"] == "ERR_DUPLICATE_PHONE"
    assert skip[1].errors[0]["column_name"] == "phone"

    fail = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="error")
    assert fail[1].status == "fail"
    assert fail[1].errors[0]["error_code"] == "ERR_DUPLICATE_PHONE"

    merge = classify_rows(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="merge")
    assert merge[1].status == "import"  # merge target resolved at insert time
    assert merge[1].errors == []


def test_on_duplicate_skip_is_the_default():
    from app.services.contacts_service import classify_rows, fold_counts

    outcomes = classify_rows(_dup_sheet_rows(), _dup_mapping(), [])
    assert fold_counts(outcomes) == {"total": 4, "imported": 1, "skipped": 1, "failed": 2}


def test_on_duplicate_unknown_policy_rejected():
    import pytest

    from app.core.responses import ApiError
    from app.services.contacts_service import classify_rows

    with pytest.raises(ApiError) as exc:
        classify_rows(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="overwrite")
    assert exc.value.code == "ERR_VALIDATION"


def test_preview_validity_counts_codes_and_policy():
    from app.services.contacts_service import preview_validity

    body = preview_validity(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="error")
    assert body["total_rows"] == 4
    assert body["valid"] == 1
    assert body["invalid"] == 3
    assert body["on_duplicate"] == "error"
    codes = {e["error_code"] for e in body["errors"]}
    assert codes == {"ERR_DUPLICATE_PHONE", "ERR_PHONE_INVALID", "ERR_NAME_REQUIRED"}
    dupe = next(e for e in body["errors"] if e["error_code"] == "ERR_DUPLICATE_PHONE")
    assert dupe["row_number"] == 2 and dupe["column_name"] == "phone"
    assert dupe["raw_value"] == "+8801700000500"

    # merge: the in-file duplicate is a valid merge candidate, not invalid
    merged = preview_validity(_dup_sheet_rows(), _dup_mapping(), [], on_duplicate="merge")
    assert merged["valid"] == 2 and merged["invalid"] == 2
    assert "ERR_DUPLICATE_PHONE" not in {e["error_code"] for e in merged["errors"]}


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
        "on_duplicate": "skip",
    }


# ---------------------------------------------------------------------------
# Wave A3 fix round: xlsx template + xlsx upload round-trip (stdlib zip)
# ---------------------------------------------------------------------------


def _xlsx(columns: list[str], data_rows: list[list[str]]) -> bytes:
    """Hand-built single-sheet xlsx with SHARED STRINGS (what Excel writes)."""
    import io
    import zipfile
    from xml.sax.saxutils import escape

    strings = sorted({c for row in [columns] + data_rows for c in row})
    sindex = {s: i for i, s in enumerate(strings)}
    sst = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + "".join(f"<si><t>{escape(s)}</t></si>" for s in strings)
        + "</sst>"
    )

    def col(i: int) -> str:
        return chr(65 + i)

    def row_xml(r: int, values: list[str]) -> str:
        cells = [
            f'<c r="{col(i)}{r}" t="s"><v>{sindex[v]}</v></c>' for i, v in enumerate(values)
        ]
        return f'<row r="{r}">{"".join(cells)}</row>'

    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<sheetData>"
        + row_xml(1, columns)
        + "".join(row_xml(r + 2, values) for r, values in enumerate(data_rows))
        + "</sheetData></worksheet>"
    )
    rel_ns = "http://schemas.openxmlformats.org/package/2006/relationships"
    off_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    ct_ns = "http://schemas.openxmlformats.org/package/2006/content-types"
    main_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    st = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    parts = {
        "[Content_Types].xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Types xmlns="{ct_ns}">'
            '<Default Extension="rels" ContentType="application/vnd'
            '.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            f'<Override PartName="/xl/workbook.xml" ContentType="{st}.sheet.main+xml"/>'
            f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{st}'
            '.worksheet+xml"/>'
            f'<Override PartName="/xl/sharedStrings.xml" ContentType="{st}'
            '.sharedStrings+xml"/>'
            "</Types>"
        ),
        "_rels/.rels": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Relationships xmlns="{rel_ns}">'
            f'<Relationship Id="rId1" Type="{off_ns}/officeDocument" Target="xl/workbook.xml"/>'
            "</Relationships>"
        ),
        "xl/workbook.xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<workbook xmlns="{main_ns}" xmlns:r="{off_ns}">'
            '<sheets><sheet name="template" sheetId="1" r:id="rId1"/></sheets></workbook>'
        ),
        "xl/_rels/workbook.xml.rels": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Relationships xmlns="{rel_ns}">'
            f'<Relationship Id="rId1" Type="{off_ns}/worksheet" Target="worksheets/sheet1.xml"/>'
            "</Relationships>"
        ),
        "xl/sharedStrings.xml": sst,
        "xl/worksheets/sheet1.xml": sheet,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, xml in parts.items():
            z.writestr(name, xml)
    return buf.getvalue()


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


def test_template_xlsx_round_trips_through_the_reader():
    """The composition the fix-round ruling mandates: the exact bytes
    template_xlsx() ships parse back through parse_import_file — all seven
    headers AND an appended data cell round out through the producer's own
    inlineStr encoding. Generation and reader must agree; if they ever
    disagree this fails (do not weaken the asserts)."""
    import io
    import zipfile

    from app.services.contacts_service import TEMPLATE_HEADERS, parse_import_file, template_xlsx

    raw = template_xlsx()
    assert raw[:2] == b"PK"  # PK magic routes the shipped bytes to the xlsx reader
    columns, rows = parse_import_file(raw)
    assert columns == TEMPLATE_HEADERS  # every header cell through inlineStr
    assert rows == []  # template ships a header row only

    # a data cell through the same producer encoding: reopen the shipped zip,
    # append one inlineStr data row to the sheet, re-zip, parse again
    src = zipfile.ZipFile(io.BytesIO(raw))
    sheet = src.read("xl/worksheets/sheet1.xml").decode("utf-8")
    data_row = (
        '<row r="2">'
        '<c r="A2" t="inlineStr"><is><t>Round Trip</t></is></c>'
        '<c r="B2" t="inlineStr"><is><t>+8801700000961</t></is></c>'
        "</row>"
    )
    patched = sheet.replace("</sheetData>", data_row + "</sheetData>")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in src.namelist():
            z.writestr(name, patched if name == "xl/worksheets/sheet1.xml" else src.read(name))
    columns2, rows2 = parse_import_file(buf.getvalue())
    assert columns2 == TEMPLATE_HEADERS
    assert rows2 == [
        {
            "name": "Round Trip",
            "primary_phone": "+8801700000961",
            "secondary_phone": "",
            "email": "",
            "company": "",
            "tags": "",
            "address": "",
        }
    ]


def test_xlsx_round_trips_to_csv_parse():
    """xlsx upload parses to the SAME (columns, rows) as the equivalent CSV —
    the round-trip with the shipped template's format (controller fix item 2)."""
    from app.services.contacts_service import parse_csv, parse_import_file

    xlsx = _xlsx(
        ["name", "phone"],
        [
            ["Ok Guy", "+8801700000801"],
            ["Second Guy", "+8801700000802"],
        ],
    )
    columns, rows = parse_import_file(xlsx)
    assert columns == ["name", "phone"]
    assert rows == [
        {"name": "Ok Guy", "phone": "+8801700000801"},
        {"name": "Second Guy", "phone": "+8801700000802"},
    ]
    assert (columns, rows) == parse_csv(
        "name,phone\nOk Guy,+8801700000801\nSecond Guy,+8801700000802\n"
    )


def test_xlsx_messy_cells_degrade_not_crash():
    """Formula cell (cached t="str" value), numeric phone cell, an empty
    value cell and an empty row all parse; the junk lands in row errors
    downstream, never in a crash (controller fix item 2)."""
    import io
    import zipfile

    from app.services.contacts_service import classify_rows, fold_counts, parse_import_file

    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<sheetData>"
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>8801700000901</v></c></row>'
        '<row r="3"><c r="A3" t="str"><f>CONCAT("For","mula")</f><v>Formula</v></c>'
        '<c r="B3" t="str"><f>1/0</f><v>call-084</v></c></row>'
        '<row r="4"><c r="A4" t="s"><v>2</v></c><c r="B4"><v></v></c></row>'
        '<row r="5"/>'
        "</sheetData></worksheet>"
    )
    sst = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        "<si><t>name</t></si><si><t>phone</t></si><si><t>Nur</t></si></sst>"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("xl/sharedStrings.xml", sst)
        z.writestr("xl/worksheets/sheet1.xml", sheet)
    columns, rows = parse_import_file(buf.getvalue())
    assert columns == ["name", "phone"]
    assert rows == [
        {"name": "Nur", "phone": "8801700000901"},  # numeric cell -> text
        {"name": "Formula", "phone": "call-084"},  # formula cached value
        {"name": "Nur", "phone": ""},  # empty value cell
        {"name": "", "phone": ""},  # empty row kept (SRS §7 accounting)
    ]
    # the junk then fails classification with stable codes — not the parser
    counts = fold_counts(classify_rows(rows, {"name": "name", "phone": "primary_phone"}, []))
    assert counts["total"] == 4
    assert counts["imported"] + counts["skipped"] + counts["failed"] == 4
    assert counts["failed"] >= 1  # bad phone row lands as ERR_PHONE_INVALID


def test_xlsx_invalid_zip_is_enveloped():
    import pytest

    from app.core.responses import ApiError
    from app.services.contacts_service import parse_import_file

    with pytest.raises(ApiError) as exc:
        parse_import_file(b"PK\x03\x04 definitely not a zip")
    assert exc.value.code == "ERR_IMPORT_INVALID_FILE"
    assert exc.value.status == 400


def test_csv_path_untouched_by_magic_routing():
    from app.services.contacts_service import parse_import_file

    columns, rows = parse_import_file(b"\xef\xbb\xbfname,phone\r\nA,+8801700000809\r\n")
    assert columns == ["name", "phone"]
    assert rows == [{"name": "A", "phone": "+8801700000809"}]


