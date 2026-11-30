"""Contacts domain services (FR-201/202/203/204/206, P2.1–P2.6).

Pure decision helpers (validation, mapping, row classification, cursors) are
module-level functions with local tests; DB access always goes through
TenantRepository on a tenant_session transaction (05_Schema §3).
"""

import base64
import csv
import io
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    ARRAY,
    Text,
    and_,
    bindparam,
    func,
    literal_column,
    or_,
    select,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.db.base import utcnow
from app.db.repository import TenantRepository
from app.db.session import schedule_dispatch
from app.models.contacts import Company, Contact, CustomField, ImportJob, ImportRowError
from app.models.workspace import UserMembership, Workspace
from app.services import audit_service
from app.services.limits_service import effective_plan, enforce_limit, limit_for
from app.tasks.base import run_in_tenant

# ---------------------------------------------------------------------------
# Locked constants + stable error codes
# ---------------------------------------------------------------------------

CONTACT_FIELDS = ("name", "primary_phone", "secondary_phone", "email", "company", "tags", "address")
TEMPLATE_HEADERS = list(CONTACT_FIELDS)
MAX_EXPORT_ROWS = 10_000  # NFR-10: ≤10k per request; clients chain by cursor
MAX_IMPORT_ROWS = 10_000  # rows ride the broker/job row until files land (P2.13)
MAX_BULK_IDS = 500
# 02_AppFlow §3 step 1 "dedupe choices (skip/merge)": the UI offers a choice,
# the server takes this param. merge semantics ruled by the controller
# (wave-A3 fix round): fill-blanks-only — the incoming row's non-null values
# fill ONLY fields empty/null on the matched contact; nothing non-null is
# ever overwritten. error fails the row with ERR_DUPLICATE_PHONE.
ON_DUPLICATE_POLICIES = ("skip", "merge", "error")
# preview shows the first N invalid rows per 02_AppFlow §3 step 1; the FULL
# report stays with the async job (GET /imports/{id}/errors, ≤1000). Sample
# size ruled by the controller (wave-A3 fix round): 50 stands.
PREVIEW_ERROR_SAMPLE = 50

# Bengali + English header aliases → canonical fields (BD chaos sheets, SRS §7)
_ALIASES: dict[str, str] = {
    "name": "name",
    "full name": "name",
    "contact name": "name",
    "customer name": "name",
    "নাম": "name",
    "phone": "primary_phone",
    "phone number": "primary_phone",
    "primary phone": "primary_phone",
    "primary_phone": "primary_phone",
    "mobile": "primary_phone",
    "mobile number": "primary_phone",
    "ফোন": "primary_phone",
    "ফোন নম্বর": "primary_phone",
    "মোবাইল": "primary_phone",
    "secondary phone": "secondary_phone",
    "alt phone": "secondary_phone",
    "alternate phone": "secondary_phone",
    "secondary_phone": "secondary_phone",
    "মোবাইল ২": "secondary_phone",
    "email": "email",
    "e-mail": "email",
    "ইমেইল": "email",
    "company": "company",
    "company name": "company",
    "organization": "company",
    "organisation": "company",
    "কোম্পানি": "company",
    "tags": "tags",
    "tag": "tags",
    "ট্যাগস": "tags",
    "address": "address",
    "ঠিকানা": "address",
}

_PHONE_CHARS = re.compile(r"[+0-9()\-. ]{1,20}")
_FIELD_KEY = re.compile(r"[a-z0-9_]{1,40}")
_FIELD_ENTITIES = ("contact", "company", "deal")
_FIELD_TYPES = ("text", "number", "date", "select", "multiselect")


# ---------------------------------------------------------------------------
# Cursors (keyset: created_at + id, urlsafe base64 opaque token)
# ---------------------------------------------------------------------------


def encode_cursor(created_at: datetime, row_id: uuid.UUID) -> str:
    raw = f"{created_at.isoformat()}|{row_id}".encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        ts_raw, uid_raw = base64.urlsafe_b64decode(padded).decode().split("|")
        return datetime.fromisoformat(ts_raw), uuid.UUID(uid_raw)
    except Exception as exc:  # noqa: BLE001 — any malformed token is one error
        raise ApiError("ERR_INVALID_CURSOR", "invalid cursor", 400) from exc


# ---------------------------------------------------------------------------
# Field-level validation (P2.3)
# ---------------------------------------------------------------------------


def normalize_phone(raw: str | None) -> str | None:
    if raw is None or not raw.strip():
        return None
    value = raw.strip()
    if not _PHONE_CHARS.fullmatch(value) or sum(ch.isdigit() for ch in value) < 6:
        raise ApiError("ERR_PHONE_INVALID", f"invalid phone number: {value}", 400)
    return value


def _clean_tags(tags: list[str] | None) -> list[str]:
    return [t.strip() for t in (tags or []) if t and t.strip()]


def _defs_for_entity(definitions: list[dict[str, Any]], entity: str) -> list[dict[str, Any]]:
    # definitions missing "entity" default to contact scope (the service always
    # passes it explicitly; local tests construct contact defs)
    return [d for d in definitions if d.get("entity", "contact") == entity]


def validate_custom(
    definitions: list[dict[str, Any]], entity: str, value: dict[str, Any] | None
) -> dict[str, Any]:
    """Validate a `custom` jsonb payload against the entity's field
    definitions. Stable codes: ERR_CUSTOM_FIELD_UNKNOWN / _REQUIRED / _INVALID."""
    value = value or {}
    if not isinstance(value, dict):
        raise ApiError("ERR_CUSTOM_FIELD_INVALID", "custom must be an object", 400)
    by_key = {d["key"]: d for d in _defs_for_entity(definitions, entity)}
    for key in value:
        if key not in by_key:
            raise ApiError("ERR_CUSTOM_FIELD_UNKNOWN", f"unknown custom field '{key}'", 400)
    for key, defn in by_key.items():
        if defn.get("required") and (value.get(key) is None or value.get(key) == ""):
            raise ApiError("ERR_CUSTOM_FIELD_REQUIRED", f"custom field '{key}' is required", 400)
    for key, val in value.items():
        if val is None:
            continue
        ftype, options = str(by_key[key].get("type")), by_key[key].get("options") or []
        good, detail = _check_custom_value(ftype, options, val)
        if not good:
            raise ApiError("ERR_CUSTOM_FIELD_INVALID", f"custom field '{key}': {detail}", 400)
    return dict(value)


def _check_custom_value(ftype: str, options: list[Any], val: Any) -> tuple[bool, str]:
    if ftype == "text":
        return (True, "") if isinstance(val, str) else (False, "expected a string")
    if ftype == "number":
        good = isinstance(val, (int, float)) and not isinstance(val, bool)
        return (True, "") if good else (False, "expected a number")
    if ftype == "date":
        if not isinstance(val, str):
            return False, "expected an ISO date string"
        try:
            date.fromisoformat(val)
        except ValueError:
            return False, "expected an ISO date (YYYY-MM-DD)"
        return True, ""
    if ftype == "select":
        return (True, "") if val in options else (False, "not one of the options")
    if ftype == "multiselect":
        if not isinstance(val, list):
            return False, "expected a list"
        bad = [x for x in val if x not in options]
        return (True, "") if not bad else (False, f"unknown options: {bad}")
    return False, f"unknown field type '{ftype}'"


def validate_field_definition(
    entity: str, key: str, label: str, ftype: str, options: list[Any] | None, required: bool
) -> None:
    """Definition-time validation; raises stable ApiError codes."""
    if entity not in _FIELD_ENTITIES or ftype not in _FIELD_TYPES or not (label or "").strip():
        raise ApiError("ERR_VALIDATION", "invalid entity/type/label", 400)
    if not _FIELD_KEY.fullmatch(key or ""):
        raise ApiError("ERR_CUSTOM_FIELD_BAD_KEY", "key must match [a-z0-9_]{1,40}", 400)
    if ftype in ("select", "multiselect") and not options:
        raise ApiError("ERR_CUSTOM_FIELD_OPTIONS_REQUIRED", f"'{ftype}' fields need options", 400)


# ---------------------------------------------------------------------------
# Bulk action validation (P2.6)
# ---------------------------------------------------------------------------


def validate_bulk(
    action: str,
    ids: list[str],
    owner_id: uuid.UUID | str | None = None,
    tags: list[str] | None = None,
) -> None:
    def bad() -> ApiError:
        return ApiError("ERR_INVALID_BULK_ACTION", "invalid bulk action payload", 400)

    if action not in ("assign_owner", "tag", "delete"):
        raise bad()
    if not isinstance(ids, list) or not ids or len(ids) > MAX_BULK_IDS:
        raise bad()
    try:
        if not [uuid.UUID(str(i)) for i in ids]:
            raise bad()
    except ValueError as exc:
        raise bad() from exc
    if action == "assign_owner":
        if owner_id is None:
            raise bad()
        try:
            uuid.UUID(str(owner_id))
        except ValueError as exc:
            raise bad() from exc
    if action == "tag" and not _clean_tags(tags):
        raise bad()


# ---------------------------------------------------------------------------
# Import: parse → suggest/resolve mapping → classify rows → fold counts
# ---------------------------------------------------------------------------


def _norm_header(header: str) -> str:
    return " ".join(header.strip().lower().split())


def suggest_mapping(columns: list[str]) -> dict[str, str]:
    return {c: _ALIASES[_norm_header(c)] for c in columns if _norm_header(c) in _ALIASES}


def resolve_mapping(
    columns: list[str],
    mapping: dict[str, str],
    definitions: list[dict[str, Any]],
    entity: str,
) -> dict[str, str]:
    """Validate a user-supplied column→target map; targets are canonical
    contact fields or custom.<key>. Raises ERR_IMPORT_MAPPING_INVALID."""
    custom_keys = {d["key"] for d in _defs_for_entity(definitions, entity)}
    targets = set(CONTACT_FIELDS) | {f"custom.{k}" for k in custom_keys}
    resolved: dict[str, str] = {}
    for col, tgt in mapping.items():
        if col not in columns or tgt not in targets or tgt in resolved.values():
            raise ApiError("ERR_IMPORT_MAPPING_INVALID", f"invalid mapping: '{col}' → '{tgt}'", 400)
        resolved[col] = tgt
    return resolved


def parse_csv(text_in: str) -> tuple[list[str], list[dict[str, str]]]:
    """Parse uploaded CSV text → (columns, rows). Blank rows are kept as
    all-empty dicts so row accounting never loses a line (SRS §7)."""
    if text_in.startswith("﻿"):
        text_in = text_in[1:]
    records = list(csv.reader(io.StringIO(text_in)))
    if not records or not any(cell.strip() for cell in records[0]):
        raise ApiError("ERR_IMPORT_EMPTY_FILE", "the uploaded file has no header row", 400)
    columns = [str(cell) for cell in records[0]]
    rows: list[dict[str, str]] = []
    for record in records[1:]:
        if not any(cell.strip() for cell in record):
            record = [""] * len(columns)
        rows.append({c: v for c, v in zip(columns, record)})
    return columns, rows


def _xml_tag(el: Any) -> str:
    tag: str = el.tag
    return tag.rsplit("}", 1)[-1]


def _cell_text(cell: Any, shared: list[str]) -> str:
    """One <c> element → text: shared-string refs, inline strings, cached
    formula values and numeric cells all land as text (never crash on a
    messy sheet — junk degrades to row errors downstream)."""
    ctype = cell.get("t", "n")
    if ctype == "inlineStr":
        return "".join(t.text or "" for t in cell.iter() if _xml_tag(t) == "t")
    v = next((el for el in cell if _xml_tag(el) == "v"), None)
    if v is None:
        return ""
    if ctype == "s":
        idx = int(v.text or 0) if (v.text or "").strip().lstrip("-").isdigit() else 0
        return shared[idx] if 0 <= idx < len(shared) else ""
    return v.text or ""


def _parse_xlsx(data: bytes) -> tuple[list[str], list[dict[str, str]]]:
    """Minimal OOXML reader for the single-sheet, header-row files this
    feature round-trips with template_xlsx() (stdlib zip + ElementTree — no
    xlsx dependency exists and TRD §1 forbids adding one). Row elements the
    sheet omits entirely cannot be counted; a row element with only empty
    cells arrives as an all-empty dict, matching the CSV path."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        sheet_name = next(
            (n for n in z.namelist() if n.startswith("xl/worksheets/sheet")), None
        )
        if sheet_name is None:
            raise ApiError("ERR_IMPORT_INVALID_FILE", "no worksheet in the xlsx file", 400)
        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            sroot = ET.fromstring(z.read("xl/sharedStrings.xml"))
            shared = [
                "".join(t.text or "" for t in si.iter() if _xml_tag(t) == "t") for si in sroot
            ]
        root = ET.fromstring(z.read(sheet_name))
        grid: dict[int, dict[int, str]] = {}
        for row_el in (el for el in root.iter() if _xml_tag(el) == "row"):
            cells = grid.setdefault(int(row_el.get("r") or len(grid) + 1), {})
            pos = 0
            for cell in (el for el in row_el if _xml_tag(el) == "c"):
                letters = "".join(ch for ch in (cell.get("r") or "").upper() if ch.isalpha())
                col = 0
                for ch in letters:
                    col = col * 26 + (ord(ch) - 64)
                col = col - 1 if letters else pos
                pos = col + 1
                cells[col] = _cell_text(cell, shared)
        if not grid or not any(v.strip() for v in grid.get(1, {}).values()):
            raise ApiError("ERR_IMPORT_EMPTY_FILE", "the uploaded file has no header row", 400)
        header = grid[1]
        width = max(header) + 1
        columns = [header.get(i, "") for i in range(width)]
        rows = [
            {c: cells.get(i, "") for i, c in enumerate(columns)}
            for r, cells in sorted(grid.items())
            if r > 1
        ]
        return columns, rows
    except ApiError:
        raise
    except (zipfile.BadZipFile, ET.ParseError, ValueError, KeyError) as exc:
        raise ApiError(
            "ERR_IMPORT_INVALID_FILE", "the uploaded file is not a valid xlsx", 400
        ) from exc


def parse_import_file(data: bytes) -> tuple[list[str], list[dict[str, str]]]:
    """Route by magic, not by filename/extension (clients lie): a PK zip is
    xlsx, anything else is CSV text (utf-8-sig)."""
    if data.startswith(b"PK\x03\x04"):
        return _parse_xlsx(data)
    return parse_csv(data.decode("utf-8-sig"))


@dataclass
class RowOutcome:
    row_number: int
    status: str  # "import" | "skip" | "fail"
    data: dict[str, Any] = field(default_factory=dict)
    errors: list[dict[str, Any]] = field(default_factory=list)


def _coerce_custom_raw(ftype: str, raw: str) -> Any:
    raw = raw.strip()
    if ftype == "number":
        try:
            return int(raw)
        except ValueError:
            try:
                return float(raw)
            except ValueError:
                return raw
    if ftype == "multiselect":
        return [p.strip() for p in re.split(r"[;,]", raw) if p.strip()]
    return raw


def classify_rows(
    rows: list[dict[str, str]],
    mapping: dict[str, str],
    definitions: list[dict[str, Any]],
    on_duplicate: str = "skip",
) -> list[RowOutcome]:
    """Pure import core: per-row outcome with full error accounting. In-file
    duplicate phones are skipped with ERR_DUPLICATE_PHONE; rows the DB rejects
    at insert time become ERR_DUPLICATE_PHONE failures in run_import.

    on_duplicate policy (02_AppFlow §3 step 1 "dedupe choices (skip/merge)"):
    skip (default) counts a duplicate as skipped; error fails the row; merge
    passes the duplicate through as an import candidate — the fill-blanks
    merge happens in run_import against the contact the insert collides with
    (in-file AND pre-existing duplicates share that path)."""
    if on_duplicate not in ON_DUPLICATE_POLICIES:
        raise ApiError("ERR_VALIDATION", "on_duplicate must be skip, merge, or error", 400)
    defs = _defs_for_entity(definitions, "contact")
    types_by_key = {d["key"]: str(d.get("type")) for d in defs}
    col_for = {tgt: col for col, tgt in mapping.items()}
    seen_phones: set[str] = set()
    outcomes: list[RowOutcome] = []

    for n, row in enumerate(rows, 1):
        vals = {tgt: (row.get(col) or "") for col, tgt in mapping.items()}

        def err(code: str, target: str | None = None, raw: str | None = None) -> dict[str, Any]:
            return {
                "row_number": n,
                "column_name": col_for.get(target) if target else None,
                "error_code": code,
                "raw_value": raw,
            }

        data: dict[str, Any] = {
            "name": "",
            "primary_phone": None,
            "secondary_phone": None,
            "email": None,
            "address": None,
            "company": None,
            "tags": [],
            "custom": {},
        }
        if all(not str(v).strip() for v in vals.values()):
            outcomes.append(RowOutcome(n, "skip", data, [err("ERR_EMPTY_ROW")]))
            continue

        errors: list[dict[str, Any]] = []
        data["name"] = str(vals.get("name", "")).strip()
        if not data["name"]:
            errors.append(err("ERR_NAME_REQUIRED", "name", vals.get("name")))
        elif len(data["name"]) > 200:
            errors.append(err("ERR_NAME_TOO_LONG", "name", vals.get("name")))
        for tgt_phone in ("primary_phone", "secondary_phone"):
            raw = str(vals.get(tgt_phone, "")).strip()
            if raw:
                try:
                    data[tgt_phone] = normalize_phone(raw)
                except ApiError:
                    errors.append(err("ERR_PHONE_INVALID", tgt_phone, raw))
        data["email"] = str(vals.get("email", "")).strip() or None
        data["address"] = str(vals.get("address", "")).strip() or None
        data["company"] = str(vals.get("company", "")).strip() or None
        data["tags"] = [
            t.strip() for t in re.split(r"[;,]", str(vals.get("tags", ""))) if t.strip()
        ]
        for tgt_custom, raw in vals.items():
            if tgt_custom.startswith("custom.") and raw.strip():
                key = tgt_custom[len("custom.") :]
                data["custom"][key] = _coerce_custom_raw(types_by_key.get(key, "text"), raw)
        for key, val in list(data["custom"].items()):
            try:
                validate_custom(defs, "contact", {key: val})
            except ApiError as exc:
                col = col_for.get(f"custom.{key}") or f"custom.{key}"
                errors.append(
                    {
                        "row_number": n,
                        "column_name": col,
                        "error_code": exc.code,
                        "raw_value": str(val),
                    }
                )
                data["custom"].pop(key)
        for defn in defs:
            if defn.get("required") and defn["key"] not in data["custom"]:
                errors.append(err("ERR_CUSTOM_FIELD_REQUIRED", f"custom.{defn['key']}"))

        if errors:
            outcomes.append(RowOutcome(n, "fail", data, errors))
        elif data["primary_phone"] and data["primary_phone"] in seen_phones:
            if on_duplicate == "merge":
                # let run_import's insert collide, then fill-blanks merge
                outcomes.append(RowOutcome(n, "import", data))
            else:
                outcomes.append(
                    RowOutcome(
                        n,
                        "fail" if on_duplicate == "error" else "skip",
                        data,
                        [err("ERR_DUPLICATE_PHONE", "primary_phone", data["primary_phone"])],
                    )
                )
        else:
            if data["primary_phone"]:
                seen_phones.add(data["primary_phone"])
            outcomes.append(RowOutcome(n, "import", data))
    return outcomes


def fold_counts(outcomes: list[RowOutcome]) -> dict[str, int]:
    """The 0-silent-loss accounting invariant: total == imported+skipped+failed."""
    return {
        "total": len(outcomes),
        "imported": sum(1 for o in outcomes if o.status == "import"),
        "skipped": sum(1 for o in outcomes if o.status == "skip"),
        "failed": sum(1 for o in outcomes if o.status == "fail"),
    }


def preview_validity(
    rows: list[dict[str, str]],
    mapping: dict[str, str],
    definitions: list[dict[str, Any]],
    on_duplicate: str = "skip",
) -> dict[str, Any]:
    """Per-row-validity preview (02_AppFlow §3 step 1): counts for every row,
    but only the first PREVIEW_ERROR_SAMPLE invalid rows in the payload — the
    full report stays with the async job. Same codes as run ImportRowErrors.
    Under merge, in-file duplicates count as valid (they fill-blanks merge)."""
    if on_duplicate not in ON_DUPLICATE_POLICIES:
        raise ApiError("ERR_VALIDATION", "on_duplicate must be skip, merge, or error", 400)
    outcomes = classify_rows(rows, mapping, definitions, on_duplicate)
    counts = fold_counts(outcomes)
    invalid: list[dict[str, Any]] = [
        {
            "row_number": e["row_number"],
            "column_name": e.get("column_name"),
            "error_code": e["error_code"],
            "raw_value": e.get("raw_value"),
        }
        for o in outcomes
        if o.status != "import"
        for e in o.errors
    ]
    return {
        "total_rows": counts["total"],
        "valid": counts["imported"],
        "invalid": counts["skipped"] + counts["failed"],
        "errors": invalid[:PREVIEW_ERROR_SAMPLE],
        "errors_truncated": len(invalid) > PREVIEW_ERROR_SAMPLE,
        "on_duplicate": on_duplicate,
    }


# ---------------------------------------------------------------------------
# Template + export CSV (P2.4/P2.5)
# ---------------------------------------------------------------------------


def template_csv() -> str:
    return "﻿" + ",".join(TEMPLATE_HEADERS) + "\r\n"


def template_xlsx() -> bytes:
    """Minimal .xlsx template (02_AppFlow §3 "Download template", P2.4 ledger
    says XLSX): a zip of five XML parts with inline-string cells — no xlsx
    dependency exists in requirements (R-A12) and TRD §1 forbids adding one
    for this. shortcut: single fixed sheet, header row only — upgrade when an
    xlsx lib lands for upload parsing."""
    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<sheetData><row r="1">'
        + "".join(
            f'<c r="{chr(65 + i)}1" t="inlineStr"><is><t>{h}</t></is></c>'
            for i, h in enumerate(TEMPLATE_HEADERS)
        )
        + "</row></sheetData></worksheet>"
    )
    rel_ns = "http://schemas.openxmlformats.org/package/2006/relationships"
    off_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    ct_ns = "http://schemas.openxmlformats.org/package/2006/content-types"
    main_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    sheet_type = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    parts = {
        "[Content_Types].xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<Types xmlns="{ct_ns}">'
            '<Default Extension="rels" ContentType="application/vnd'
            '.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            f'<Override PartName="/xl/workbook.xml" ContentType="{sheet_type}.sheet.main+xml"/>'
            f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="{sheet_type}'
            '.worksheet+xml"/>'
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
        "xl/worksheets/sheet1.xml": sheet,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, xml in parts.items():
            z.writestr(name, xml)
    return buf.getvalue()


def export_csv(contacts: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator="\r\n")
    writer.writerow(TEMPLATE_HEADERS)
    for c in contacts:
        writer.writerow(
            [
                c.get("name") or "",
                c.get("primary_phone") or "",
                c.get("secondary_phone") or "",
                c.get("email") or "",
                c.get("company") or "",
                "; ".join(c.get("tags") or []),
                c.get("address") or "",
            ]
        )
    return "﻿" + buf.getvalue()


# ---------------------------------------------------------------------------
# Serialization + scoped fetch helpers
# ---------------------------------------------------------------------------


def _contact_dict(c: Contact) -> dict[str, Any]:
    return {
        "id": str(c.id),
        "name": c.name,
        "primary_phone": c.primary_phone,
        "secondary_phone": c.secondary_phone,
        "email": c.email,
        "address": c.address,
        "company_id": str(c.company_id) if c.company_id else None,
        "owner_id": str(c.owner_id) if c.owner_id else None,
        "tags": list(c.tags or []),
        "custom": dict(c.custom or {}),
        "created_at": c.created_at.isoformat(),
        "updated_at": c.updated_at.isoformat(),
        "deleted_at": c.deleted_at.isoformat() if c.deleted_at else None,
    }


def _company_dict(co: Company) -> dict[str, Any]:
    return {
        "id": str(co.id),
        "name": co.name,
        "domain": co.domain,
        "address": co.address,
        "custom": dict(co.custom or {}),
        "created_at": co.created_at.isoformat(),
        "updated_at": co.updated_at.isoformat(),
        "deleted_at": co.deleted_at.isoformat() if co.deleted_at else None,
    }


def _field_dict(f: CustomField) -> dict[str, Any]:
    return {
        "id": str(f.id),
        "entity": f.entity,
        "key": f.key,
        "label": f.label,
        "type": f.type,
        "options": f.options,
        "required": f.required,
        "position": f.position,
    }


def _job_dict(job: ImportJob) -> dict[str, Any]:
    mapping = dict(job.mapping or {})
    mapping.pop("rows", None)  # row payloads are worker-only, never re-served
    return {
        "job_id": str(job.id),
        "entity": job.entity,
        "status": job.status,
        "total_rows": job.total_rows,
        "imported_rows": job.imported_rows,
        "skipped_rows": job.skipped_rows,
        "failed_rows": job.failed_rows,
        "mapping": mapping,
        "created_at": job.created_at.isoformat(),
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


async def _field_defs(
    session: AsyncSession, tenant_id: uuid.UUID, entity: str
) -> list[dict[str, Any]]:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(
        CustomField, select(CustomField).where(CustomField.entity == entity)
    ).order_by(CustomField.position, CustomField.created_at)
    rows = (await session.execute(stmt)).scalars().all()
    return [_field_dict(f) for f in rows]


async def _scoped_one(
    session: AsyncSession,
    repo: TenantRepository,
    model: Any,
    row_id: uuid.UUID,
    message: str = "not found",
) -> Any:
    stmt = repo.tenant_filter(model, select(model).where(model.id == row_id))
    if hasattr(model, "deleted_at"):
        stmt = stmt.where(model.deleted_at.is_(None))
    row = (await session.execute(stmt)).scalars().first()
    if row is None:
        raise ApiError("ERR_NOT_FOUND", message, 404)
    return row


async def _valid_company(
    session: AsyncSession, repo: TenantRepository, company_id: Any
) -> uuid.UUID | None:
    if company_id is None:
        return None
    cid = uuid.UUID(str(company_id))
    await _scoped_one(session, repo, Company, cid, message="company not found")
    return cid


async def _valid_owner(
    session: AsyncSession, repo: TenantRepository, owner_id: Any
) -> uuid.UUID | None:
    if owner_id is None:
        return None
    oid = uuid.UUID(str(owner_id))
    stmt = repo.tenant_filter(
        UserMembership,
        select(UserMembership).where(
            UserMembership.user_id == oid,
            UserMembership.deactivated_at.is_(None),
        ),
    )
    if (await session.execute(stmt)).scalars().first() is None:
        raise ApiError("ERR_NOT_FOUND", "owner is not an active member", 404)
    return oid


def _keyset_order(stmt: Any, model: Any, limit: int, cursor: str | None, max_limit: int) -> Any:
    stmt = stmt.order_by(model.created_at.desc(), model.id.desc())
    limit = max(1, min(int(limit or max_limit), max_limit))
    if cursor:
        ts, rid = decode_cursor(cursor)
        stmt = stmt.where(
            or_(model.created_at < ts, and_(model.created_at == ts, model.id < rid))
        )
    return stmt.limit(limit)


def _next_cursor(rows: list[Any], limit: int) -> str | None:
    return encode_cursor(rows[-1].created_at, rows[-1].id) if len(rows) == limit else None


def clamp_limit(limit: int | None, max_limit: int) -> int:
    """Single clamp so order/limit and cursor use the SAME effective limit
    (review Important 5: mismatched limits silently truncated pages)."""
    return max(1, min(int(limit or max_limit), max_limit))


# ---------------------------------------------------------------------------
# Contacts CRUD + list (P2.1, FR-201)
# ---------------------------------------------------------------------------


async def create_contact(
    session: AsyncSession, tenant_id: uuid.UUID, payload: dict[str, Any], created_by: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ApiError("ERR_VALIDATION", "name is required", 400)
    await enforce_limit(session, tenant_id, "contacts")  # FR-902, BRS §6
    defs = await _field_defs(session, tenant_id, "contact")
    contact = Contact(
        tenant_id=repo.tenant_id,  # tenant from JWT only — never client input
        name=name,
        primary_phone=normalize_phone(payload.get("primary_phone")),
        secondary_phone=normalize_phone(payload.get("secondary_phone")),
        email=payload.get("email"),
        address=payload.get("address"),
        company_id=await _valid_company(session, repo, payload.get("company_id")),
        owner_id=await _valid_owner(session, repo, payload.get("owner_id")),
        tags=_clean_tags(payload.get("tags")),
        custom=validate_custom(defs, "contact", payload.get("custom")),
        created_by=created_by,
    )
    try:
        async with session.begin_nested():
            session.add(contact)
            await session.flush()
    except IntegrityError as exc:
        raise ApiError("ERR_DUPLICATE_PHONE", "phone already exists", 409) from exc
    return _contact_dict(contact)


async def get_contact(
    session: AsyncSession, tenant_id: uuid.UUID, contact_id: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    contact = await _scoped_one(session, repo, Contact, contact_id, message="contact not found")
    return _contact_dict(contact)


async def update_contact(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    contact_id: uuid.UUID,
    patch: dict[str, Any],
    user_id: uuid.UUID,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    contact = await _scoped_one(session, repo, Contact, contact_id, message="contact not found")
    if "name" in patch:
        name = str(patch.get("name") or "").strip()
        if not name:
            raise ApiError("ERR_VALIDATION", "name is required", 400)
        contact.name = name
    if "primary_phone" in patch:
        contact.primary_phone = normalize_phone(patch.get("primary_phone"))
    if "secondary_phone" in patch:
        contact.secondary_phone = normalize_phone(patch.get("secondary_phone"))
    for fname in ("email", "address"):
        if fname in patch:
            setattr(contact, fname, patch.get(fname))
    if "company_id" in patch:
        contact.company_id = await _valid_company(session, repo, patch.get("company_id"))
    if "owner_id" in patch:
        contact.owner_id = await _valid_owner(session, repo, patch.get("owner_id"))
    if "tags" in patch:
        contact.tags = _clean_tags(patch.get("tags"))
    if "custom" in patch:
        merged = {**(contact.custom or {}), **(patch.get("custom") or {})}
        defs = await _field_defs(session, tenant_id, "contact")
        contact.custom = validate_custom(defs, "contact", merged)
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError as exc:
        raise ApiError("ERR_DUPLICATE_PHONE", "phone already exists", 409) from exc
    return _contact_dict(contact)


async def soft_delete_contact(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    contact_id: uuid.UUID,
    actor_id: uuid.UUID | None = None,
    ip: str | None = None,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    contact = await _scoped_one(session, repo, Contact, contact_id, message="contact not found")
    contact.deleted_at = utcnow()
    # FR-905 (R-H3): actor_id is None until the API passes claims.sub
    await audit_service.log(
        session,
        tenant_id,
        audit_service.ACTION_CONTACT_DELETE,
        actor_id=actor_id,
        entity="contact",
        entity_id=contact.id,
        ip=ip,
    )
    return {"id": str(contact.id), "deleted": True}


async def list_contacts(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    query: str | None = None,
    owner_id: uuid.UUID | None = None,
    tag: str | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(Contact, select(Contact).where(Contact.deleted_at.is_(None)))
    if query:
        like = f"%{query}%"
        stmt = stmt.where(
            or_(
                Contact.name.ilike(like),
                Contact.primary_phone.ilike(like),
                Contact.email.ilike(like),
            )
        )
    if owner_id is not None:
        stmt = stmt.where(Contact.owner_id == uuid.UUID(str(owner_id)))
    if tag:
        stmt = stmt.where(Contact.tags.contains([tag]))
    stmt = _keyset_order(stmt, Contact, clamp_limit(limit, 100), cursor, 100)
    rows = (await session.execute(stmt)).scalars().all()
    return {
        "items": [_contact_dict(c) for c in rows],
        "next_cursor": _next_cursor(list(rows), clamp_limit(limit, 25)),
    }


# ---------------------------------------------------------------------------
# Bulk actions (P2.6, FR-206) — assign owner, tag, soft-delete
# ---------------------------------------------------------------------------


async def bulk_apply(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    action: str,
    ids: list[str],
    owner_id: uuid.UUID | None,
    tags: list[str] | None,
    actor_id: uuid.UUID,
) -> dict[str, Any]:
    validate_bulk(action, ids, owner_id=owner_id, tags=tags)
    repo = TenantRepository(session, tenant_id)
    scope = [
        Contact.tenant_id == repo.tenant_id,
        Contact.deleted_at.is_(None),
        Contact.id.in_([uuid.UUID(str(i)) for i in ids]),
    ]
    if action == "assign_owner":
        oid = await _valid_owner(session, repo, owner_id)
        res = await session.execute(update(Contact).where(*scope).values(owner_id=oid))
    elif action == "tag":
        new_tags = _clean_tags(tags)
        dedup = (
            select(func.array_agg(func.distinct(literal_column("t"))))
            .select_from(
                func.unnest(
                    literal_column("contacts.tags")
                    + bindparam("bulk_tags", value=new_tags, type_=ARRAY(Text))
                ).alias("t")
            )
            .scalar_subquery()
        )
        res = await session.execute(update(Contact).where(*scope).values(tags=dedup))
    else:  # delete
        res = await session.execute(update(Contact).where(*scope).values(deleted_at=utcnow()))
    return {"updated": int(getattr(res, "rowcount", 0) or 0)}


# ---------------------------------------------------------------------------
# Companies CRUD + contact↔company links (P2.2, FR-202)
# ---------------------------------------------------------------------------


async def create_company(
    session: AsyncSession, tenant_id: uuid.UUID, payload: dict[str, Any], created_by: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ApiError("ERR_VALIDATION", "name is required", 400)
    defs = await _field_defs(session, tenant_id, "company")
    company = Company(
        tenant_id=repo.tenant_id,
        name=name,
        domain=payload.get("domain"),
        address=payload.get("address"),
        custom=validate_custom(defs, "company", payload.get("custom")),
        created_by=created_by,
    )
    session.add(company)
    await session.flush()
    return _company_dict(company)


async def get_company(
    session: AsyncSession, tenant_id: uuid.UUID, company_id: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    company = await _scoped_one(session, repo, Company, company_id, message="company not found")
    return _company_dict(company)


async def update_company(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    company_id: uuid.UUID,
    patch: dict[str, Any],
    user_id: uuid.UUID,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    company = await _scoped_one(session, repo, Company, company_id, message="company not found")
    if "name" in patch:
        name = str(patch.get("name") or "").strip()
        if not name:
            raise ApiError("ERR_VALIDATION", "name is required", 400)
        company.name = name
    for fname in ("domain", "address"):
        if fname in patch:
            setattr(company, fname, patch.get(fname))
    if "custom" in patch:
        merged = {**(company.custom or {}), **(patch.get("custom") or {})}
        defs = await _field_defs(session, tenant_id, "company")
        company.custom = validate_custom(defs, "company", merged)
    await session.flush()
    return _company_dict(company)


async def soft_delete_company(
    session: AsyncSession, tenant_id: uuid.UUID, company_id: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    company = await _scoped_one(session, repo, Company, company_id, message="company not found")
    company.deleted_at = utcnow()
    return {"id": str(company.id), "deleted": True}


async def list_companies(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    query: str | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(Company, select(Company).where(Company.deleted_at.is_(None)))
    if query:
        stmt = stmt.where(Company.name.ilike(f"%{query}%"))
    stmt = _keyset_order(stmt, Company, clamp_limit(limit, 100), cursor, 100)
    rows = (await session.execute(stmt)).scalars().all()
    return {
        "items": [_company_dict(co) for co in rows],
        "next_cursor": _next_cursor(list(rows), clamp_limit(limit, 25)),
    }


# ---------------------------------------------------------------------------
# Custom fields CRUD (P2.3)
# ---------------------------------------------------------------------------


async def create_custom_field(
    session: AsyncSession, tenant_id: uuid.UUID, payload: dict[str, Any]
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    validate_field_definition(
        payload.get("entity", ""),
        payload.get("key", ""),
        payload.get("label", ""),
        payload.get("type", ""),
        payload.get("options"),
        bool(payload.get("required", False)),
    )
    field_row = CustomField(
        tenant_id=repo.tenant_id,
        entity=payload["entity"],
        key=payload["key"],
        label=payload["label"],
        type=payload["type"],
        options=payload.get("options"),
        required=bool(payload.get("required", False)),
        position=int(payload.get("position", 0)),
    )
    try:
        async with session.begin_nested():
            session.add(field_row)
            await session.flush()
    except IntegrityError as exc:
        raise ApiError("ERR_CUSTOM_FIELD_EXISTS", "field key already defined", 409) from exc
    return _field_dict(field_row)


async def list_custom_fields(
    session: AsyncSession, tenant_id: uuid.UUID, entity: str | None = None
) -> list[dict[str, Any]]:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(CustomField, select(CustomField))
    if entity:
        stmt = stmt.where(CustomField.entity == entity)
    stmt = stmt.order_by(CustomField.entity, CustomField.position, CustomField.created_at)
    rows = (await session.execute(stmt)).scalars().all()
    return [_field_dict(f) for f in rows]


async def update_custom_field(
    session: AsyncSession, tenant_id: uuid.UUID, field_id: uuid.UUID, patch: dict[str, Any]
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    field_row = await _scoped_one(
        session, repo, CustomField, field_id, message="custom field not found"
    )
    for fname in ("label", "options", "required", "position"):
        if fname in patch:
            setattr(field_row, fname, patch.get(fname))
    validate_field_definition(
        field_row.entity,
        field_row.key,
        str(field_row.label),
        str(patch.get("type", field_row.type)),
        field_row.options,
        bool(field_row.required),
    )
    if "type" in patch:
        field_row.type = str(patch["type"])
    await session.flush()
    return _field_dict(field_row)


async def delete_custom_field(
    session: AsyncSession, tenant_id: uuid.UUID, field_id: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    field_row = await _scoped_one(
        session, repo, CustomField, field_id, message="custom field not found"
    )
    await session.delete(field_row)
    return {"id": str(field_row.id), "deleted": True}


# ---------------------------------------------------------------------------
# Import pipeline (P2.4, FR-203)
# ---------------------------------------------------------------------------


def dispatch_import(
    session: AsyncSession,
    job_id: uuid.UUID,
    tenant_id: uuid.UUID,
    rows: list[dict[str, str]],
    mapping: dict[str, str],
    on_duplicate: str = "skip",
) -> None:
    # rows ride the broker until the files/MinIO flow lands (P2.13, ruling R-A1);
    # queued to fire AFTER commit — before-commit dispatch loses jobs to
    # faster workers (review Important 3)
    schedule_dispatch(
        session,
        run_import_task,
        {"args": [str(job_id), str(tenant_id), rows, mapping, on_duplicate]},
    )


async def create_import(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    created_by: uuid.UUID,
    filename: str,
    data: bytes,
    entity: str,
    mapping: dict[str, str] | None,
    on_duplicate: str = "skip",
) -> dict[str, Any]:
    if entity != "contact":
        raise ApiError("ERR_VALIDATION", "only contact imports exist in v1", 400)
    columns, rows = parse_import_file(data)
    if len(rows) > MAX_IMPORT_ROWS:
        raise ApiError("ERR_IMPORT_TOO_LARGE", f"max {MAX_IMPORT_ROWS} rows per import", 400)
    suggested = suggest_mapping(columns)
    defs = await _field_defs(session, tenant_id, "contact")
    resolved = resolve_mapping(columns, mapping, defs, "contact") if mapping else None
    stored: dict[str, Any] = {"columns": columns}
    if resolved is not None:
        stored["map"] = resolved
        stored["on_duplicate"] = on_duplicate
    else:
        stored["rows"] = rows  # mapping phase will dispatch these (R-A1)
    job = ImportJob(
        tenant_id=TenantRepository(session, tenant_id).tenant_id,
        created_by=created_by,
        entity="contact",
        status="pending" if resolved is not None else "mapping",
        total_rows=len(rows),
        mapping=stored,
    )
    session.add(job)
    await session.flush()
    if resolved is not None:
        dispatch_import(session, job.id, tenant_id, rows, resolved, on_duplicate)
    return {
        "job_id": str(job.id),
        "status": job.status,
        "total_rows": len(rows),
        "columns": columns,
        "suggested_mapping": suggested,
        "preview": rows[:5],
        # 02_AppFlow §3 step 1: preview carries per-row validity — evaluated
        # against the client mapping, else the auto-guess (always editable
        # downstream via POST /imports/{id}/preview)
        "validity": preview_validity(rows, resolved or suggested, defs, on_duplicate),
    }


async def preview_import(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    job_id: uuid.UUID,
    mapping: dict[str, str],
    on_duplicate: str = "skip",
) -> dict[str, Any]:
    """Validity preview for an edited mapping (02_AppFlow §3 step 1): no state
    change, no dispatch — the run still happens at mapping-apply."""
    repo = TenantRepository(session, tenant_id)
    job = await _scoped_one(session, repo, ImportJob, job_id, message="import job not found")
    if job.status != "mapping":
        raise ApiError("ERR_IMPORT_STATE", "job is not awaiting a mapping", 409)
    stored = dict(job.mapping or {})
    columns = list(stored.get("columns") or [])
    rows = list(stored.get("rows") or [])
    if not rows:
        raise ApiError("ERR_IMPORT_STATE", "row payloads missing — re-upload the file", 409)
    defs = await _field_defs(session, tenant_id, "contact")
    resolved = resolve_mapping(columns, mapping, defs, "contact")
    return preview_validity(rows, resolved, defs, on_duplicate)


async def apply_import_mapping(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    job_id: uuid.UUID,
    mapping: dict[str, str],
    on_duplicate: str = "skip",
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    job = await _scoped_one(session, repo, ImportJob, job_id, message="import job not found")
    if job.status != "mapping":
        raise ApiError("ERR_IMPORT_STATE", "job is not awaiting a mapping", 409)
    if on_duplicate not in ON_DUPLICATE_POLICIES:
        raise ApiError("ERR_VALIDATION", "on_duplicate must be skip, merge, or error", 400)
    stored = dict(job.mapping or {})
    columns = list(stored.get("columns") or [])
    rows = list(stored.get("rows") or [])
    if not rows:
        raise ApiError("ERR_IMPORT_STATE", "row payloads missing — re-upload the file", 409)
    defs = await _field_defs(session, tenant_id, "contact")
    resolved = resolve_mapping(columns, mapping, defs, "contact")
    job.mapping = {"columns": columns, "map": resolved, "on_duplicate": on_duplicate}
    job.status = "pending"
    await session.flush()
    dispatch_import(session, job.id, tenant_id, rows, resolved, on_duplicate)
    return _job_dict(job)


async def get_import(
    session: AsyncSession, tenant_id: uuid.UUID, job_id: uuid.UUID
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    job = await _scoped_one(session, repo, ImportJob, job_id, message="import job not found")
    return _job_dict(job)


async def list_import_errors(
    session: AsyncSession, tenant_id: uuid.UUID, job_id: uuid.UUID
) -> list[dict[str, Any]]:
    repo = TenantRepository(session, tenant_id)
    stmt = (
        repo.tenant_filter(
            ImportRowError,
            select(ImportRowError).where(ImportRowError.import_job_id == job_id),
        )
        .order_by(ImportRowError.row_number)
        .limit(1000)
    )
    rows = (await session.execute(stmt)).scalars().all()
    return [
        {
            "row_number": e.row_number,
            "column_name": e.column_name,
            "error_code": e.error_code,
            "raw_value": e.raw_value,
        }
        for e in rows
    ]


def _remaining_contact_slots(session: Any, tenant_id: uuid.UUID) -> int | None:
    """Plan contact cap minus live contacts (None = unlimited or no workspace)."""
    ws = session.execute(
        select(Workspace).where(Workspace.id == tenant_id)
    ).scalars().first()
    if ws is None:
        return None
    limit = limit_for(effective_plan(ws.plan, ws.trial_ends_at), "contacts")
    if limit is None:
        return None
    live = session.execute(
        select(func.count())
        .select_from(Contact)
        .where(Contact.tenant_id == tenant_id, Contact.deleted_at.is_(None))
    ).scalar_one()
    return limit - int(live)


def _merge_into_existing(
    session: Any,
    tenant_id: uuid.UUID,
    d: dict[str, Any],
    company_id: uuid.UUID | None,
) -> tuple[list[str], uuid.UUID] | None:
    """Fill-blanks-only merge (controller ruling, wave-A3 fix round): the
    incoming row's non-null values fill ONLY fields empty/null on the matched
    contact; nothing non-null is ever overwritten. Returns (filled fields,
    existing contact id) — None when the conflicting contact vanished between
    the failed insert and this lookup (race: fail the row instead)."""
    existing = session.execute(
        select(Contact).where(
            Contact.tenant_id == tenant_id,
            Contact.primary_phone == d.get("primary_phone"),
            Contact.deleted_at.is_(None),
        )
    ).scalars().first()
    if existing is None:
        return None
    filled: list[str] = []

    def fill(field: str, incoming: Any, is_set: bool) -> None:
        if incoming and not is_set:
            setattr(existing, field, incoming)
            filled.append(field)

    fill("name", d.get("name"), bool((existing.name or "").strip()))
    fill("secondary_phone", d.get("secondary_phone"), bool(existing.secondary_phone))
    fill("email", d.get("email"), bool(existing.email))
    fill("address", d.get("address"), bool(existing.address))
    if company_id and not existing.company_id:
        existing.company_id = company_id
        filled.append("company")
    if d.get("tags") and not existing.tags:
        existing.tags = list(d["tags"])
        filled.append("tags")
    if d.get("custom"):
        custom = dict(existing.custom or {})
        for key, val in d["custom"].items():
            if val is not None and key not in custom:
                custom[key] = val
                filled.append(f"custom.{key}")
        if any(f.startswith("custom.") for f in filled):
            existing.custom = custom
    session.flush()
    return filled, existing.id


def run_import(
    session: Any,  # sync Session (Celery worker path; R-P09 transaction pooling)
    tenant_id: uuid.UUID,
    job_id: uuid.UUID,
    rows: list[dict[str, str]],
    mapping: dict[str, str],
    created_by: uuid.UUID | None = None,
    on_duplicate: str = "skip",
) -> None:
    """Worker body: classify → insert per row (savepoint per row so one bad
    row never kills the batch) → write row errors → fold counts → done."""
    repo = TenantRepository(session, tenant_id)
    job = session.execute(
        repo.tenant_filter(ImportJob, select(ImportJob).where(ImportJob.id == job_id))
    ).scalars().first()
    if job is None or job.status != "pending":
        return
    actor = created_by or job.created_by
    job.status = "running"
    session.flush()

    defs = [
        _field_dict(f)
        for f in session.execute(
            select(CustomField).where(
                CustomField.tenant_id == repo.tenant_id, CustomField.entity == "contact"
            )
        ).scalars().all()
    ]
    outcomes = classify_rows(rows, mapping, defs, on_duplicate)
    counts = fold_counts(outcomes)
    company_cache: dict[str, uuid.UUID] = {}
    error_rows: list[ImportRowError] = []
    runtime_fails = 0
    remaining = _remaining_contact_slots(session, repo.tenant_id)  # R-E6: rows past the cap fail

    def flush_error(row_number: int, code: str, raw: str | None, column: str | None) -> None:
        error_rows.append(
            ImportRowError(
                tenant_id=repo.tenant_id,
                import_job_id=job_id,
                row_number=row_number,
                column_name=column,
                error_code=code,
                raw_value=raw,
            )
        )

    for outcome in outcomes:
        if outcome.status != "import":
            for e in outcome.errors:
                flush_error(
                    e["row_number"], e["error_code"], e.get("raw_value"), e.get("column_name")
                )
            continue
        if remaining is not None and remaining <= 0:
            runtime_fails += 1
            flush_error(outcome.row_number, "ERR_CONTACT_LIMIT", None, None)
            continue
        d = outcome.data
        company_id = None
        if d.get("company"):
            key = str(d["company"]).strip().lower()
            if key in company_cache:
                company_id = company_cache[key]
            else:
                existing = session.execute(
                    select(Company).where(
                        Company.tenant_id == repo.tenant_id,
                        func.lower(Company.name) == key,
                        Company.deleted_at.is_(None),
                    )
                ).scalars().first()
                if existing is None:  # ruling R-A2: auto-create missing companies
                    existing = Company(
                        tenant_id=repo.tenant_id, name=str(d["company"]).strip(), created_by=actor
                    )
                    session.add(existing)
                    session.flush()
                company_cache[key] = existing.id
                company_id = existing.id
        contact = Contact(
            tenant_id=repo.tenant_id,
            name=d["name"],
            primary_phone=d.get("primary_phone"),
            secondary_phone=d.get("secondary_phone"),
            email=d.get("email"),
            address=d.get("address"),
            company_id=company_id,
            tags=list(d.get("tags") or []),
            custom=dict(d.get("custom") or {}),
            created_by=actor,
        )
        try:
            with session.begin_nested():
                session.add(contact)
                session.flush()
        except IntegrityError:
            merged = None
            if on_duplicate == "merge":
                # fill-blanks-only into the contact the insert collided with;
                # merged rows count in imported_rows (applied, invariant kept)
                merged = _merge_into_existing(session, repo.tenant_id, d, company_id)
            if merged is not None:
                filled_fields, existing_id = merged
                # merge entries ride the row report: code marks the merge,
                # raw_value = existing contact id, column_name = fields filled
                flush_error(
                    outcome.row_number, "MERGED_WITH_EXISTING", str(existing_id),
                    ",".join(filled_fields) or None,
                )
            else:
                runtime_fails += 1
                flush_error(
                    outcome.row_number,
                    "ERR_DUPLICATE_PHONE",
                    d.get("primary_phone"),
                    "primary_phone",
                )
        else:
            if remaining is not None:
                remaining -= 1
    for row_error in error_rows:
        session.add(row_error)
    job.total_rows = counts["total"]
    job.imported_rows = counts["imported"] - runtime_fails
    job.skipped_rows = counts["skipped"]
    job.failed_rows = counts["failed"] + runtime_fails
    job.status = "done"
    job.finished_at = utcnow()
    session.flush()


# Celery task lives here because tasks/ files are outside this phase's allowed
# file set (R-A8); the controller may relocate it to app/tasks/imports.py.
from app.tasks.celery_app import celery_app  # noqa: E402


@celery_app.task(name="contacts.run_import")  # type: ignore[misc]
def run_import_task(
    job_id: str,
    tenant_id: str,
    rows: list[dict[str, str]],
    mapping: dict[str, str],
    on_duplicate: str = "skip",
) -> None:
    tid = uuid.UUID(tenant_id)
    run_in_tenant(
        tid,
        lambda session: run_import(
            session, tid, uuid.UUID(job_id), rows, mapping, on_duplicate=on_duplicate
        ),
    )


# ---------------------------------------------------------------------------
# Export (P2.5, FR-204) — chunked CSV, ≤10k rows per request
# ---------------------------------------------------------------------------


async def export_page(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    limit: int = MAX_EXPORT_ROWS,
    cursor: str | None = None,
    actor_id: uuid.UUID | None = None,
    ip: str | None = None,
) -> tuple[str, str | None]:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(Contact, select(Contact).where(Contact.deleted_at.is_(None)))
    stmt = _keyset_order(
        stmt, Contact, clamp_limit(limit, MAX_EXPORT_ROWS), cursor, MAX_EXPORT_ROWS
    )
    rows = (await session.execute(stmt)).scalars().all()
    names: dict[uuid.UUID, str] = {}
    company_ids = {c.company_id for c in rows if c.company_id}
    if company_ids:
        co_rows = await session.execute(
            select(Company.id, Company.name).where(Company.id.in_(company_ids))
        )
        names = {r[0]: r[1] for r in co_rows}
    contacts = [
        {
            "name": c.name,
            "primary_phone": c.primary_phone,
            "secondary_phone": c.secondary_phone,
            "email": c.email,
            "company": names.get(c.company_id) if c.company_id else None,
            "tags": list(c.tags or []),
            "address": c.address,
        }
        for c in rows
    ]
    # FR-905 (R-H3): actor_id is None until the API passes claims.sub
    await audit_service.log(
        session,
        tenant_id,
        audit_service.ACTION_EXPORT_RUN,
        actor_id=actor_id,
        entity="contact",
        diff={"rows": len(contacts)},
        ip=ip,
    )
    return export_csv(contacts), _next_cursor(list(rows), clamp_limit(limit, MAX_EXPORT_ROWS))
