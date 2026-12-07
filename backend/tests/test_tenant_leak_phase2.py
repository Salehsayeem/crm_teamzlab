"""P4.1 wave 1 — the consolidated tenant-leak matrix for every Phase-2
resource (CI-blocking, 05_Schema §3 + CLAUDE.md rule 8).

Matrix of record: 21 resource rows -> 48 distinct cells (the brief's prose
says 47 but its Cells column sums to 48 — row 17's R and W columns carry the
identical mark-paid probe; all distinct cells are implemented, none dropped —
delta pinned in the task report). Every cell runs the REAL request path under
the real app role (bikri_app, NOBYPASSRLS, zero overrides) with bearer tokens
from the real OTP chain, seeds tenant B's row through the admin engine
(registry ledger), and pairs every negative with a positive control so a
route bug cannot masquerade as a pass. Cross-tenant write cells assert the B
row is byte-unchanged afterwards. B-side values carry unique LEAKPROBE-*
markers; absence is the assertion everywhere, aggregates included.

Convention codes (brief): detail read -> 404 ERR_NOT_FOUND; collection read
-> 200 with zero B rows; write on B row id -> 404 + byte-unchanged; forged
tenant in body -> never lands under B (actual behavior pinned). Cells whose
actual behavior differs from the brief are marked PINNED below and listed in
the report's matrix addendum.
"""

import hashlib
import hmac
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import text

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401
from tests.leak_matrix import (  # noqa: F401  (fixtures ride pytest resolution)
    TENANT_TABLES,
    boot_app,
    count_where,
    ledger,
    login,
    marker,
    otp_code,
    phone,
    row_snapshot,
    seed_activity,
    seed_audit,
    seed_channel,
    seed_company,
    seed_contact,
    seed_custom_field,
    seed_deal,
    seed_dues,
    seed_file,
    seed_import_error,
    seed_import_job,
    seed_inbox_entry,
    seed_invoice,
    seed_member,
    seed_message,
    seed_payment,
    seed_pipeline,
    seed_user,
    seed_view,
    seed_workspace,
)


def _today_window() -> datetime:
    """A due_at guaranteed inside the service's Dhaka 'today' window."""
    from app.services.activities_service import day_end_utc

    return day_end_utc(datetime.now(timezone.utc)) - timedelta(minutes=90)


def _png(payload: bytes) -> bytes:
    """Upload bytes that pass the MIME sniffer (magic-byte sniffing, R-A12)."""
    return b"\x89PNG\r\n\x1a\n" + payload.ljust(16, b"\x00")


def _not_found(resp, code: str = "ERR_NOT_FOUND") -> None:
    assert resp.status_code == 404, resp.text
    body = resp.json()
    assert body["ok"] is False
    assert body["error"]["code"] == code


def _absent(payload: object, *needles: str) -> None:
    blob = json.dumps(payload, default=str)
    for n in needles:
        assert n not in blob, f"leak: {n} present in payload"


def _membership_id(admin, tid, uid) -> str:
    with admin.connect() as conn:
        return str(
            conn.execute(
                text("SELECT id FROM user_memberships WHERE tenant_id = :t AND user_id = :u"),
                {"t": str(tid), "u": str(uid)},
            ).scalar()
        )


def _two_tenants(admin, ids, caplog, client):
    """Standard skeleton: A principal (real JWT) + B tenant + B owner via admin."""
    a = login(client, caplog, admin, ids, "Alpha")
    b_tid = seed_workspace(admin, ids, "Bravo")
    b_uid = seed_user(admin, ids)
    seed_member(admin, ids, b_tid, b_uid, "owner")
    return a, b_tid, b_uid


# ---------------------------------------------------------------------------
# Row 1 — contacts (/contacts, /{id}, /bulk, /export)
# ---------------------------------------------------------------------------


def test_row01_contacts_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_contact = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_contact = seed_contact(admin, ids, b_tid, b_uid, marker())

    own = client.get(f"/api/v1/contacts/{a_contact}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_contact))
    _not_found(client.get(f"/api/v1/contacts/{b_contact}", headers=a["headers"]))


def test_row01_contacts_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_name, b_name = marker(), marker()
    seed_contact(admin, ids, a["tid"], a["uid"], a_name)
    seed_contact(admin, ids, b_tid, b_uid, b_name)

    resp = client.get("/api/v1/contacts?limit=100", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_name in str(resp.json())  # positive control: own row visible
    _absent(resp.json(), b_name, str(b_tid))


def test_row01_contacts_export_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_name, b_name = marker(), marker()
    seed_contact(admin, ids, a["tid"], a["uid"], a_name)
    seed_contact(admin, ids, b_tid, b_uid, b_name)

    resp = client.get("/api/v1/contacts/export", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_name in resp.text  # control
    assert b_name not in resp.text
    assert str(b_tid) not in resp.text


def test_row01_contacts_write_404_and_bulk_not_applied(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_contact = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_contact = seed_contact(admin, ids, b_tid, b_uid, marker())
    before = row_snapshot(admin, "contacts", str(b_contact))

    _not_found(
        client.patch(
            f"/api/v1/contacts/{b_contact}", json={"name": "hijacked"}, headers=a["headers"]
        )
    )
    # bulk on the B id must be a scoped no-op — PINNED actual: 200 {"updated": 0}
    resp = client.post(
        "/api/v1/contacts/bulk",
        json={"action": "tag", "ids": [str(b_contact)], "tags": ["hijack"]},
        headers=a["headers"],
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["updated"] == 0
    assert row_snapshot(admin, "contacts", str(b_contact)) == before
    # control: the same bulk action applies in-tenant
    ctl = client.post(
        "/api/v1/contacts/bulk",
        json={"action": "tag", "ids": [str(a_contact)], "tags": ["ctl"]},
        headers=a["headers"],
    )
    assert ctl.status_code == 200 and ctl.json()["data"]["updated"] == 1, ctl.text


# ---------------------------------------------------------------------------
# Row 2 — contact timeline (360 UNION)
# ---------------------------------------------------------------------------


def test_row02_timeline_union_never_b(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    a_act = seed_activity(
        admin, ids, a["tid"], a["uid"], marker(), contact_id=a_cid, due_at=_today_window()
    )
    a_dues = seed_dues(admin, ids, a["tid"], a["uid"], a_cid, marker(), Decimal("500.00"))
    a_pay = seed_payment(admin, ids, a["tid"], a["uid"], a_dues, Decimal("100.00"))
    a_ch = seed_channel(admin, ids, a["tid"], a["uid"], "pnid-tl-a")
    a_msg = seed_message(admin, ids, a["tid"], a_ch, a_cid, marker())

    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    b_act = seed_activity(
        admin, ids, b_tid, b_uid, marker(), contact_id=b_cid, due_at=_today_window()
    )
    b_dues = seed_dues(admin, ids, b_tid, b_uid, b_cid, marker(), Decimal("500.00"))
    b_pay = seed_payment(admin, ids, b_tid, b_uid, b_dues, Decimal("100.00"))
    b_ch = seed_channel(admin, ids, b_tid, b_uid, "pnid-tl-b")
    b_msg = seed_message(admin, ids, b_tid, b_ch, b_cid, marker())
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    b_deal = seed_deal(
        admin, ids, b_tid, b_uid, b_pid, b_sids[0], marker(), Decimal("500.00"), contact_id=b_cid
    )

    _not_found(client.get(f"/api/v1/contacts/{b_cid}/timeline", headers=a["headers"]))
    own = client.get(f"/api/v1/contacts/{a_cid}/timeline", headers=a["headers"])
    assert own.status_code == 200, own.text
    payload = own.json()
    assert payload["data"]["items"], "control: own timeline must render events"
    # the UNION is activities + messages + payments + deals (05_Schema §3)
    for visible in (str(a_act), str(a_msg), str(a_pay)):
        assert visible in str(payload), f"control failed: {visible} missing"
    _absent(
        payload, str(b_act), str(b_dues), str(b_pay), str(b_msg), str(b_deal), str(b_cid)
    )


# ---------------------------------------------------------------------------
# Row 3 — companies
# ---------------------------------------------------------------------------


def test_row03_companies_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_co = seed_company(admin, ids, a["tid"], a["uid"], marker())
    b_co = seed_company(admin, ids, b_tid, b_uid, marker())

    own = client.get(f"/api/v1/companies/{a_co}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_co))
    _not_found(client.get(f"/api/v1/companies/{b_co}", headers=a["headers"]))


def test_row03_companies_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_name, b_name = marker(), marker()
    seed_company(admin, ids, a["tid"], a["uid"], a_name)
    seed_company(admin, ids, b_tid, b_uid, b_name)

    resp = client.get("/api/v1/companies", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_name in str(resp.json())
    _absent(resp.json(), b_name, str(b_tid))


def test_row03_companies_write_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_co = seed_company(admin, ids, a["tid"], a["uid"], marker())
    b_co = seed_company(admin, ids, b_tid, b_uid, marker())
    before = row_snapshot(admin, "companies", str(b_co))

    _not_found(
        client.patch(f"/api/v1/companies/{b_co}", json={"name": "hijacked"}, headers=a["headers"])
    )
    assert row_snapshot(admin, "companies", str(b_co)) == before
    ctl = client.patch(
        f"/api/v1/companies/{a_co}", json={"name": "ctl-" + marker()}, headers=a["headers"]
    )
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 4 — custom-fields
# ---------------------------------------------------------------------------


def test_row04_custom_fields_detail_unaddressable(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    seed_custom_field(admin, ids, a["tid"], marker())
    b_fid = seed_custom_field(admin, ids, b_tid, marker())

    # PINNED actual: no GET /custom-fields/{id} route exists (openapi:
    # custom-fields(2) = list+create, patch+delete) — a B field is not
    # individually addressable at all; 405 Method Not Allowed, never data.
    resp = client.get(f"/api/v1/custom-fields/{b_fid}", headers=a["headers"])
    assert resp.status_code == 405, resp.text
    _absent(resp.json(), str(b_fid))


def test_row04_custom_fields_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_key, b_key = marker(), marker()
    seed_custom_field(admin, ids, a["tid"], a_key)
    seed_custom_field(admin, ids, b_tid, b_key)

    resp = client.get("/api/v1/custom-fields", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_key in str(resp.json())
    _absent(resp.json(), b_key, str(b_tid))


def test_row04_custom_fields_write_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_fid = seed_custom_field(admin, ids, a["tid"], marker())
    b_fid = seed_custom_field(admin, ids, b_tid, marker())
    before = row_snapshot(admin, "custom_fields", str(b_fid))

    _not_found(
        client.patch(
            f"/api/v1/custom-fields/{b_fid}", json={"label": "hijack"}, headers=a["headers"]
        )
    )
    assert row_snapshot(admin, "custom_fields", str(b_fid)) == before
    ctl = client.patch(
        f"/api/v1/custom-fields/{a_fid}", json={"label": "ctl"}, headers=a["headers"]
    )
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 5 — pipelines + stages (incl. /stages/reorder)
# ---------------------------------------------------------------------------


def test_row05_pipelines_detail_unaddressable(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")

    # PINNED actual: no GET /pipelines/{id} or GET /{id}/stages routes exist
    # (openapi pipelines(6)); B pipelines/stages are not individually
    # addressable — 405, never data. Visibility proof rides the list cell.
    assert client.get(f"/api/v1/pipelines/{b_pid}", headers=a["headers"]).status_code == 405
    assert client.get(f"/api/v1/pipelines/{b_pid}/stages", headers=a["headers"]).status_code == 405
    for sid in b_sids:
        resp = client.get(f"/api/v1/pipelines/{b_pid}/stages/{sid}", headers=a["headers"])
        assert resp.status_code == 405


def test_row05_pipelines_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")

    resp = client.get("/api/v1/pipelines", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert str(a_pid) in str(payload)  # control (stages are nested in the list)
    assert str(a_sids[0]) in str(payload)
    _absent(payload, str(b_pid), *[str(s) for s in b_sids], str(b_tid))


def test_row05_pipelines_write_404_and_reorder_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    b_stages_before = {str(s): row_snapshot(admin, "stages", str(s)) for s in b_sids}

    _not_found(
        client.patch(
            f"/api/v1/pipelines/{b_pid}", json={"name": "hijacked"}, headers=a["headers"]
        )
    )
    _not_found(
        client.patch(
            f"/api/v1/pipelines/{b_pid}/stages/reorder",
            json={"stage_ids": [str(s) for s in reversed(b_sids)]},
            headers=a["headers"],
        )
    )
    assert row_snapshot(admin, "pipelines", str(b_pid))["name"] == "BPipe"
    for sid, snap in b_stages_before.items():
        assert row_snapshot(admin, "stages", sid) == snap
    # controls: both routes work in-tenant
    ctl = client.patch(
        f"/api/v1/pipelines/{a_pid}", json={"name": "ARenamed"}, headers=a["headers"]
    )
    assert ctl.status_code == 200, ctl.text
    ctl = client.patch(
        f"/api/v1/pipelines/{a_pid}/stages/reorder",
        json={"stage_ids": [str(s) for s in reversed(a_sids)]},
        headers=a["headers"],
    )
    assert ctl.status_code == 200, ctl.text
    assert [s["id"] for s in ctl.json()["data"]["stages"]] == [str(s) for s in reversed(a_sids)]


# ---------------------------------------------------------------------------
# Row 6 — deals
# ---------------------------------------------------------------------------


def test_row06_deals_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    a_deal = seed_deal(
        admin, ids, a["tid"], a["uid"], a_pid, a_sids[0], marker(), Decimal("100.00")
    )
    b_deal = seed_deal(
        admin, ids, b_tid, b_uid, b_pid, b_sids[0], marker(), Decimal("100.00")
    )

    own = client.get(f"/api/v1/deals/{a_deal}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_deal))
    _not_found(client.get(f"/api/v1/deals/{b_deal}", headers=a["headers"]))


def test_row06_deals_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    a_title, b_title = marker(), marker()
    seed_deal(admin, ids, a["tid"], a["uid"], a_pid, a_sids[0], a_title, Decimal("100.00"))
    seed_deal(admin, ids, b_tid, b_uid, b_pid, b_sids[0], b_title, Decimal("100.00"))

    resp = client.get("/api/v1/deals", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_title in str(resp.json())
    _absent(resp.json(), b_title, str(b_pid), str(b_tid))


def test_row06_deals_write_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    a_deal = seed_deal(
        admin, ids, a["tid"], a["uid"], a_pid, a_sids[0], marker(), Decimal("100.00")
    )
    b_deal = seed_deal(
        admin, ids, b_tid, b_uid, b_pid, b_sids[0], marker(), Decimal("100.00")
    )
    before = row_snapshot(admin, "deals", str(b_deal))

    # a stage move is the write a stranger would try — 404, invisible means
    # untouchable; the B deal must stay byte-identical
    _not_found(
        client.patch(
            f"/api/v1/deals/{b_deal}", json={"stage_id": str(a_sids[0])}, headers=a["headers"]
        )
    )
    assert row_snapshot(admin, "deals", str(b_deal)) == before
    ctl = client.patch(
        f"/api/v1/deals/{a_deal}", json={"stage_id": str(a_sids[1])}, headers=a["headers"]
    )
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 7 — activities (incl. /today, /done)
# ---------------------------------------------------------------------------


def test_row07_activities_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_act = seed_activity(
        admin, ids, a["tid"], a["uid"], marker(), due_at=_today_window(), contact_id=a_cid
    )
    b_act = seed_activity(
        admin, ids, b_tid, b_uid, marker(), due_at=_today_window(), contact_id=b_cid
    )

    own = client.get(f"/api/v1/activities/{a_act}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_act))
    _not_found(client.get(f"/api/v1/activities/{b_act}", headers=a["headers"]))


def test_row07_activities_today_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_subject, b_subject = marker(), marker()
    seed_activity(
        admin,
        ids,
        a["tid"],
        a["uid"],
        a_subject,
        due_at=_today_window(),
        assignee=a["uid"],
        contact_id=a_cid,
    )
    seed_activity(
        admin,
        ids,
        b_tid,
        b_uid,
        b_subject,
        due_at=_today_window(),
        assignee=b_uid,
        contact_id=b_cid,
    )

    resp = client.get("/api/v1/activities/today", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_subject in str(resp.json())  # control: own today task visible
    _absent(resp.json(), b_subject, str(b_tid))


def test_row07_activities_done_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_act = seed_activity(
        admin, ids, a["tid"], a["uid"], marker(), due_at=_today_window(), contact_id=a_cid
    )
    b_act = seed_activity(
        admin, ids, b_tid, b_uid, marker(), due_at=_today_window(), contact_id=b_cid
    )
    before = row_snapshot(admin, "activities", str(b_act))

    _not_found(client.post(f"/api/v1/activities/{b_act}/done", headers=a["headers"]))
    assert row_snapshot(admin, "activities", str(b_act)) == before
    ctl = client.post(f"/api/v1/activities/{a_act}/done", headers=a["headers"])
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 8 — dues
# ---------------------------------------------------------------------------


def test_row08_dues_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_dues = seed_dues(admin, ids, a["tid"], a["uid"], a_cid, marker(), Decimal("1234.50"))
    b_dues = seed_dues(admin, ids, b_tid, b_uid, b_cid, marker(), Decimal("9999.99"))

    own = client.get(f"/api/v1/dues/{a_dues}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_dues))
    _not_found(client.get(f"/api/v1/dues/{b_dues}", headers=a["headers"]))


def test_row08_dues_list_summary_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_title = marker()
    seed_dues(admin, ids, a["tid"], a["uid"], a_cid, a_title, Decimal("1234.50"))
    b_dues = seed_dues(admin, ids, b_tid, b_uid, b_cid, marker(), Decimal("9999.99"))

    resp = client.get("/api/v1/dues", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert a_title in str(payload)  # control
    # the summary must be A's total EXACTLY — B's 9999.99 must not blend in
    assert payload["data"]["summary"]["outstanding"] == "1234.50"
    _absent(payload, str(b_dues), "9999.99", str(b_tid))


def test_row08_dues_write_unaddressable(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    b_dues = seed_dues(admin, ids, b_tid, b_uid, b_cid, marker(), Decimal("9999.99"))
    before = row_snapshot(admin, "dues_accounts", str(b_dues))

    # PINNED actual: the dues API exposes no PATCH route at all (openapi
    # dues(3): POST/GET collection, GET statement, POST payments) — PATCH is
    # 405 Method Not Allowed; the real write surface (payments) is row 9.
    resp = client.patch(f"/api/v1/dues/{b_dues}", json={"title": "hijack"}, headers=a["headers"])
    assert resp.status_code == 405, resp.text
    assert row_snapshot(admin, "dues_accounts", str(b_dues)) == before


# ---------------------------------------------------------------------------
# Row 9 — payments (/dues/{id}/payments)
# ---------------------------------------------------------------------------


def test_row09_payment_to_b_dues_404_no_row(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_dues = seed_dues(admin, ids, a["tid"], a["uid"], a_cid, marker(), Decimal("1000.00"))
    b_dues = seed_dues(admin, ids, b_tid, b_uid, b_cid, marker(), Decimal("1000.00"))
    before = row_snapshot(admin, "dues_accounts", str(b_dues))

    _not_found(
        client.post(
            f"/api/v1/dues/{b_dues}/payments",
            json={"amount": "500.00", "method": "cash"},
            headers=a["headers"],
        )
    )
    assert count_where(admin, "payments", "dues_account_id = :i", {"i": str(b_dues)}) == 0
    assert row_snapshot(admin, "dues_accounts", str(b_dues)) == before
    # control: the same payment lands in-tenant and the balance derives
    ctl = client.post(
        f"/api/v1/dues/{a_dues}/payments",
        json={"amount": "400.00", "method": "cash"},
        headers=a["headers"],
    )
    assert ctl.status_code == 200, ctl.text
    stmt = client.get(f"/api/v1/dues/{a_dues}", headers=a["headers"])
    assert stmt.json()["data"]["balance"] == "600.00", stmt.text


# ---------------------------------------------------------------------------
# Row 10 — inbox (list, thread, resolve, dismiss, convert)
# ---------------------------------------------------------------------------


def test_row10_inbox_thread_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_ch = seed_channel(admin, ids, a["tid"], a["uid"], "pnid-ibx-a1")
    b_ch = seed_channel(admin, ids, b_tid, b_uid, "pnid-ibx-b1")
    a_body = marker()
    a_msg = seed_message(admin, ids, a["tid"], a_ch, a_cid, a_body)
    b_msg = seed_message(admin, ids, b_tid, b_ch, b_cid, marker())
    a_entry = seed_inbox_entry(admin, ids, a["tid"], a_ch, a_cid, marker(), a_msg)
    b_entry = seed_inbox_entry(admin, ids, b_tid, b_ch, b_cid, marker(), b_msg)

    own = client.get(f"/api/v1/inbox/{a_entry}/thread", headers=a["headers"])
    assert own.status_code == 200, own.text
    assert a_body in str(own.json())  # control
    _absent(own.json(), str(b_msg), str(b_cid))
    _not_found(client.get(f"/api/v1/inbox/{b_entry}/thread", headers=a["headers"]))


def test_row10_inbox_list_no_b_entries(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_ch = seed_channel(admin, ids, a["tid"], a["uid"], "pnid-ibx-a2")
    b_ch = seed_channel(admin, ids, b_tid, b_uid, "pnid-ibx-b2")
    a_snippet, b_snippet = marker(), marker()
    seed_inbox_entry(admin, ids, a["tid"], a_ch, a_cid, a_snippet)
    b_entry = seed_inbox_entry(admin, ids, b_tid, b_ch, b_cid, b_snippet)

    resp = client.get("/api/v1/inbox", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_snippet in str(resp.json())  # control
    _absent(resp.json(), b_snippet, str(b_entry), str(b_cid), str(b_tid))


def test_row10_inbox_triage_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker())
    a_ch = seed_channel(admin, ids, a["tid"], a["uid"], "pnid-ibx-a3")
    b_ch = seed_channel(admin, ids, b_tid, b_uid, "pnid-ibx-b3")
    a_entry = seed_inbox_entry(admin, ids, a["tid"], a_ch, a_cid, marker())
    b_entry = seed_inbox_entry(admin, ids, b_tid, b_ch, b_cid, marker())
    before = row_snapshot(admin, "lead_inbox", str(b_entry))

    _not_found(client.post(f"/api/v1/inbox/{b_entry}/resolve", headers=a["headers"]))
    _not_found(client.post(f"/api/v1/inbox/{b_entry}/dismiss", headers=a["headers"]))
    _not_found(
        client.post(
            f"/api/v1/inbox/{b_entry}/convert", json={"name": "hijack"}, headers=a["headers"]
        )
    )
    assert row_snapshot(admin, "lead_inbox", str(b_entry)) == before  # still 'new'
    ctl = client.post(f"/api/v1/inbox/{a_entry}/resolve", headers=a["headers"])
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 11 — messages (/messages/send)
# ---------------------------------------------------------------------------


def test_row11_send_to_b_contact_404_no_message(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    # the send target needs a phone (WhatsApp destination); B's is unreachable
    a_cid = seed_contact(admin, ids, a["tid"], a["uid"], marker(), primary_phone=phone())
    b_cid = seed_contact(admin, ids, b_tid, b_uid, marker(), primary_phone=phone())
    seed_channel(admin, ids, a["tid"], a["uid"], "pnid-msg-a")  # send needs a channel

    _not_found(
        client.post(
            "/api/v1/messages/send",
            json={"contact_id": str(b_cid), "body": "hello"},
            headers=a["headers"],
        )
    )
    assert count_where(admin, "messages", "contact_id = :i", {"i": str(b_cid)}) == 0
    # control: the same send lands in-tenant and persists one message
    ctl = client.post(
        "/api/v1/messages/send",
        json={"contact_id": str(a_cid), "body": "ctl " + marker()},
        headers=a["headers"],
    )
    assert ctl.status_code == 200, ctl.text
    assert count_where(admin, "messages", "contact_id = :i", {"i": str(a_cid)}) == 1
    # register the API-created message so the ledger sweep can remove it
    with admin.connect() as conn:
        ids["messages"].extend(
            str(r[0])
            for r in conn.execute(
                text("SELECT id FROM messages WHERE contact_id = :i"), {"i": str(a_cid)}
            )
        )


# ---------------------------------------------------------------------------
# Row 12 — files (upload, download-url)
# ---------------------------------------------------------------------------


def test_row12_files_upload_is_a_scoped(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b = login(client, caplog, admin, ids, "Bravo-Files")

    resp = client.post(
        "/api/v1/files/upload",
        params={"filename": "probe.png", "kind": "attachment"},
        content=_png(b"LEAKPROBE-A"),
        headers=a["headers"],
    )
    assert resp.status_code == 200, resp.text
    fid = resp.json()["data"]["id"]
    ids["files"].append(fid)

    own = client.get(f"/api/v1/files/{fid}/download-url", headers=a["headers"])
    assert own.status_code == 200, own.text  # A-scoped: resolvable by A
    _not_found(client.get(f"/api/v1/files/{fid}/download-url", headers=b["headers"]))


def test_row12_files_download_url_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_file = seed_file(admin, ids, b_tid, b_uid, f"{b_tid}/{marker()}")

    _not_found(client.get(f"/api/v1/files/{b_file}/download-url", headers=a["headers"]))
    # control: an A-owned file round-trips the same route
    up = client.post(
        "/api/v1/files/upload",
        params={"filename": "probe.png"},
        content=_png(b"LEAKPROBE-A2"),
        headers=a["headers"],
    )
    assert up.status_code == 200, up.text
    a_fid = up.json()["data"]["id"]
    ids["files"].append(a_fid)
    own = client.get(f"/api/v1/files/{a_fid}/download-url", headers=a["headers"])
    assert own.status_code == 200, own.text


# ---------------------------------------------------------------------------
# Row 13 — views (saved views, personal scope)
# ---------------------------------------------------------------------------


def test_row13_views_detail_unaddressable(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_view = seed_view(admin, ids, b_tid, b_uid, marker())

    # PINNED actual: no GET /views/{id} route exists (openapi views(2) =
    # list+create, patch+delete) — a B view is not individually addressable;
    # 405, never data.
    resp = client.get(f"/api/v1/views/{b_view}", headers=a["headers"])
    assert resp.status_code == 405, resp.text
    _absent(resp.json(), str(b_view))


def test_row13_views_list_no_b_views(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_name, b_name = marker(), marker()
    seed_view(admin, ids, a["tid"], a["uid"], a_name)
    b_view = seed_view(admin, ids, b_tid, b_uid, b_name)

    resp = client.get("/api/v1/views", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    assert a_name in str(resp.json())  # control
    _absent(resp.json(), b_name, str(b_view), str(b_tid))


def test_row13_views_write_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_view = seed_view(admin, ids, a["tid"], a["uid"], marker())
    b_view = seed_view(admin, ids, b_tid, b_uid, marker())
    before = row_snapshot(admin, "saved_views", str(b_view))

    _not_found(
        client.patch(f"/api/v1/views/{b_view}", json={"name": "hijack"}, headers=a["headers"])
    )
    _not_found(client.delete(f"/api/v1/views/{b_view}", headers=a["headers"]))
    assert row_snapshot(admin, "saved_views", str(b_view)) == before
    ctl = client.patch(f"/api/v1/views/{a_view}", json={"name": "ctl"}, headers=a["headers"])
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 14 — members (list, role, deactivate)
# ---------------------------------------------------------------------------


def test_row14_members_list_no_b_members(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_mem = _membership_id(admin, b_tid, b_uid)

    resp = client.get("/api/v1/members", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    own_ids = [i["membership_id"] for i in payload["data"]["items"]]
    assert _membership_id(admin, a["tid"], a["uid"]) in own_ids  # control
    _absent(payload, b_mem, str(b_uid), str(b_tid))


def test_row14_members_role_404_byte_unchanged(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    """Cross-tenant negative: role change on B's membership -> 404 + row
    byte-unchanged. NOTE (DEFECT-BE-001, ledgered by P4.2 and re-verified by
    this suite): the members WRITE path runs on a bare no-GUC SessionLocal, so
    under FORCE RLS every membership is invisible and this 404 holds for
    cross-tenant AND own-tenant rows alike. The contract probes for the
    write routes live in the two strict-xfail tests below this one."""
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_mem = _membership_id(admin, b_tid, b_uid)
    before = row_snapshot(admin, "user_memberships", b_mem)

    _not_found(
        client.patch(
            f"/api/v1/members/{b_mem}/role", json={"role": "admin"}, headers=a["headers"]
        )
    )
    assert row_snapshot(admin, "user_memberships", b_mem) == before


def test_row14_members_deactivate_404_byte_unchanged(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_mem = _membership_id(admin, b_tid, b_uid)
    before = row_snapshot(admin, "user_memberships", b_mem)

    _not_found(client.post(f"/api/v1/members/{b_mem}/deactivate", headers=a["headers"]))
    assert row_snapshot(admin, "user_memberships", b_mem) == before  # still active


_XF_BE001 = (
    "DEFECT-BE-001 (ledgered, backend frozen): the members write path runs on "
    "a bare SessionLocal that never sets app.tenant_id, so under FORCE RLS its "
    "membership SELECT sees zero rows even OWN-TENANT — 404 instead of the "
    "200 contract. Strict xfail like P4.2's test_permission_matrix_e2e.py: "
    "when the backend is fixed this probe PASSES and fails the suite loudly "
    "until the marker is removed."
)


@pytest.mark.xfail(strict=True, reason=_XF_BE001)
def test_row14_members_role_own_tenant_contract(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    """Positive control for the role route at FULL contract strength (200)."""
    client, admin, ids = boot_app
    a = login(client, caplog, admin, ids, "Alpha")
    member_uid = seed_user(admin, ids)
    seed_member(admin, ids, a["tid"], member_uid, "member")
    own_mem = _membership_id(admin, a["tid"], member_uid)

    resp = client.patch(
        f"/api/v1/members/{own_mem}/role", json={"role": "admin"}, headers=a["headers"]
    )
    assert resp.status_code == 200, resp.text


@pytest.mark.xfail(strict=True, reason=_XF_BE001)
def test_row14_members_deactivate_own_tenant_contract(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    """Positive control for the deactivate route at FULL contract strength."""
    client, admin, ids = boot_app
    a = login(client, caplog, admin, ids, "Alpha")
    member_uid = seed_user(admin, ids)
    seed_member(admin, ids, a["tid"], member_uid, "member")
    own_mem = _membership_id(admin, a["tid"], member_uid)

    resp = client.post(f"/api/v1/members/{own_mem}/deactivate", headers=a["headers"])
    assert resp.status_code == 200, resp.text


# ---------------------------------------------------------------------------
# Row 15 — workspace (GET/PATCH, switch-workspace)
# ---------------------------------------------------------------------------


def _multi_membership_user(admin, ids):
    """One user, owner in A and member in B — the JWT tid decides visibility."""
    tid_a = seed_workspace(admin, ids, "Alpha-Multi")
    tid_b = seed_workspace(admin, ids, "Bravo-Multi")
    ph = phone()
    uid = seed_user(admin, ids, ph)
    seed_member(admin, ids, tid_a, uid, "owner")
    seed_member(admin, ids, tid_b, uid, "member")
    return tid_a, tid_b, uid, ph


def test_row15_workspace_get_returns_jwt_tid_workspace(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    tid_a, tid_b, uid, ph = _multi_membership_user(admin, ids)
    code = otp_code(client, caplog, ph)
    resp = client.post(
        "/api/v1/auth/otp/verify", json={"target": ph, "purpose": "login", "code": code}
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    jwt_tid = data["workspace_id"]
    assert jwt_tid in (str(tid_a), str(tid_b))
    headers = {"Authorization": f"Bearer {data['access_token']}"}

    resp = client.get("/api/v1/workspace", headers=headers)
    assert resp.status_code == 200, resp.text
    payload = resp.json()["data"]
    assert payload["id"] == jwt_tid  # the JWT tid's workspace, never the other
    other_tid = str(tid_b) if jwt_tid == str(tid_a) else str(tid_a)
    with admin.connect() as conn:
        own_name = conn.execute(
            text("SELECT name FROM workspaces WHERE id = :i"), {"i": jwt_tid}
        ).scalar()
        other_name = conn.execute(
            text("SELECT name FROM workspaces WHERE id = :i"), {"i": other_tid}
        ).scalar()
    assert payload["name"] == own_name
    _absent(resp.json(), other_name, other_tid)


def test_row15_switch_to_non_member_workspace_403(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    tid_a, tid_b, uid, ph = _multi_membership_user(admin, ids)
    tid_c = seed_workspace(admin, ids, "Charlie-NoMember")
    code = otp_code(client, caplog, ph)
    resp = client.post(
        "/api/v1/auth/otp/verify", json={"target": ph, "purpose": "login", "code": code}
    )
    assert resp.status_code == 200, resp.text
    headers = {"Authorization": f"Bearer {resp.json()['data']['access_token']}"}

    ctl = client.post(
        "/api/v1/auth/switch-workspace", json={"workspace_id": str(tid_b)}, headers=headers
    )
    assert ctl.status_code == 200, ctl.text  # control: a real membership switches
    resp = client.post(
        "/api/v1/auth/switch-workspace", json={"workspace_id": str(tid_c)}, headers=headers
    )
    assert resp.status_code == 403, resp.text
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


# ---------------------------------------------------------------------------
# Row 16 — audit (owner-only)
# ---------------------------------------------------------------------------


def test_row16_audit_owner_list_no_b_rows(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    seed_audit(admin, ids, b_tid, b_uid, "leakprobe.login", "leakprobe-entity")

    resp = client.get("/api/v1/audit", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    actions = [i["action"] for i in payload["data"]["items"]]
    assert "auth.login" in actions  # control: A's real login trail is there
    _absent(payload, "leakprobe", str(b_uid), str(b_tid))


# ---------------------------------------------------------------------------
# Row 17 — billing (subscription, invoices, manual-invoice, mark-paid)
# (brief row 17 lists the mark-paid probe in BOTH its R and W columns — one
#  distinct probe; the 3 cells below cover all four named surfaces)
# ---------------------------------------------------------------------------


def test_row17_invoices_list_a_only(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_inv = seed_invoice(admin, ids, b_tid, Decimal("9999999.00"))
    a_inv = seed_invoice(admin, ids, a["tid"], Decimal("1234.00"))

    resp = client.get("/api/v1/billing/invoices", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert str(a_inv) in str(payload)  # control
    _absent(payload, str(b_inv), "9999999", str(b_tid))


def test_row17_subscription_a_only(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_inv = seed_invoice(admin, ids, b_tid, Decimal("9999999.00"))

    resp = client.get("/api/v1/billing/subscription", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    assert "plan" in payload["data"]
    _absent(payload, str(b_inv), "9999999", str(b_tid), str(b_uid))


def test_row17_mark_paid_b_invoice_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b_inv = seed_invoice(admin, ids, b_tid, Decimal("9999999.00"))
    a_inv = seed_invoice(admin, ids, a["tid"], Decimal("1234.00"))
    before = row_snapshot(admin, "invoices", str(b_inv))

    _not_found(
        client.post(f"/api/v1/billing/manual-invoice/{b_inv}/mark-paid", headers=a["headers"])
    )
    assert row_snapshot(admin, "invoices", str(b_inv)) == before  # still pending
    ctl = client.post(f"/api/v1/billing/manual-invoice/{a_inv}/mark-paid", headers=a["headers"])
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 18 — dashboard (KPIs + funnel) — distinct-value probe
# ---------------------------------------------------------------------------


def test_row18_dashboard_kpis_and_funnel_never_b(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_pid, a_sids = seed_pipeline(admin, ids, a["tid"], "APipe")
    seed_deal(
        admin, ids, a["tid"], a["uid"], a_pid, a_sids[0], marker(), Decimal("1234.50")
    )
    b_pid, b_sids = seed_pipeline(admin, ids, b_tid, "BPipe")
    b_deal = seed_deal(
        admin, ids, b_tid, b_uid, b_pid, b_sids[0], marker(), Decimal("9999999.00")
    )

    resp = client.get("/api/v1/dashboard", headers=a["headers"])
    assert resp.status_code == 200, resp.text
    payload = resp.json()
    # A's open value is the whole truth — B's marker deal cannot blend in
    assert payload["data"]["kpis"]["pipeline_open_value"] == "1234.50"
    funnel = payload["data"]["funnel"]
    assert sum(f["deal_count"] for f in funnel) == 1
    assert str(a_sids[0]) in [f["stage_id"] for f in funnel]
    _absent(payload, str(b_deal), "9999999", str(b_pid), str(b_sids[0]), str(b_tid))


# ---------------------------------------------------------------------------
# Row 19 — imports (job, preview, mapping, errors)
# ---------------------------------------------------------------------------


def test_row19_imports_detail_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_job = seed_import_job(admin, ids, a["tid"], a["uid"], marker())
    b_job = seed_import_job(admin, ids, b_tid, b_uid, marker())
    b_err = seed_import_error(admin, ids, b_tid, b_job, marker())

    own = client.get(f"/api/v1/imports/{a_job}", headers=a["headers"])
    assert own.status_code == 200, own.text
    _absent(own.json(), str(b_job), str(b_err))
    own_errs = client.get(f"/api/v1/imports/{a_job}/errors", headers=a["headers"])
    assert own_errs.status_code == 200 and own_errs.json()["data"] == [], own_errs.text
    _not_found(client.get(f"/api/v1/imports/{b_job}", headers=a["headers"]))
    # PINNED actual: the errors endpoint lists tenant-filtered rows without a
    # job-existence precheck, so a B job yields 200 + [] — indistinguishable
    # from an own-tenant job with no errors (zero B rows, nothing leaks); the
    # brief's 404 expectation for this sub-probe is recorded in the addendum.
    b_errs = client.get(f"/api/v1/imports/{b_job}/errors", headers=a["headers"])
    assert b_errs.status_code == 200, b_errs.text
    assert b_errs.json()["data"] == []
    _absent(b_errs.json(), str(b_err), str(b_job))


def test_row19_imports_actions_404(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    a_job = seed_import_job(admin, ids, a["tid"], a["uid"], marker())
    b_job = seed_import_job(admin, ids, b_tid, b_uid, marker())
    before = row_snapshot(admin, "import_jobs", str(b_job))

    _not_found(
        client.post(
            f"/api/v1/imports/{b_job}/preview",
            json={"mapping": {"name": "name"}},
            headers=a["headers"],
        )
    )
    _not_found(
        client.post(
            f"/api/v1/imports/{b_job}/mapping",
            json={"mapping": {"name": "name"}},
            headers=a["headers"],
        )
    )
    assert row_snapshot(admin, "import_jobs", str(b_job)) == before  # still 'mapping'
    ctl = client.post(
        f"/api/v1/imports/{a_job}/preview",
        json={"mapping": {"name": "name"}},
        headers=a["headers"],
    )
    assert ctl.status_code == 200, ctl.text  # control


# ---------------------------------------------------------------------------
# Row 20 — push (subscribe/unsubscribe)
# ---------------------------------------------------------------------------


def test_row20_push_b_cannot_affect_a_subscription(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    b = login(client, caplog, admin, ids, "Bravo-Push")
    endpoint = f"https://push.example/{marker()}"

    sub = client.post(
        "/api/v1/push/subscribe",
        json={"endpoint": endpoint, "keys": {"p256dh": "k", "auth": "a"}, "platform": "win"},
        headers=a["headers"],
    )
    assert sub.status_code == 200, sub.text
    sub_id = sub.json()["data"]["id"]
    ids["push_subs"].append(sub_id)
    before = row_snapshot(admin, "push_subscriptions", sub_id)

    # PINNED actual: unsubscribe is tenant-scoped by the repo filter and
    # idempotent — B's call with A's endpoint is a 200 no-op {"deleted": false}
    resp = client.post(
        "/api/v1/push/unsubscribe", json={"endpoint": endpoint}, headers=b["headers"]
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["deleted"] is False
    assert row_snapshot(admin, "push_subscriptions", sub_id) == before
    # control: A unsubscribing its own endpoint really deletes it
    ctl = client.post("/api/v1/push/unsubscribe", json={"endpoint": endpoint}, headers=a["headers"])
    assert ctl.status_code == 200 and ctl.json()["data"]["deleted"] is True, ctl.text
    assert count_where(admin, "push_subscriptions", "id = :i", {"i": sub_id}) == 0


# ---------------------------------------------------------------------------
# Row 21 — webhooks (tenant resolves from channel lookup; no JWT by design)
# ---------------------------------------------------------------------------


def test_row21_webhook_unknown_channel_zero_rows(boot_app, caplog, monkeypatch):  # noqa: F811  (imported fixture, house pattern)
    secret = "probe-whatsapp-secret"
    monkeypatch.setenv("WHATSAPP_APP_SECRET", secret)
    from app.core.config import get_settings

    get_settings.cache_clear()  # boot_app cached settings before the env change
    client, admin, ids = boot_app

    unknown_channel = f"pnid-unknown-{marker()}"
    body = json.dumps(
        {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "id": "waba-leakprobe",
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "messaging_product": "whatsapp",
                                "metadata": {"phone_number_id": unknown_channel},
                                "contacts": [
                                    {
                                        "profile": {"name": "Stranger"},
                                        "wa_id": "8801700999999",
                                    }
                                ],
                                "messages": [
                                    {
                                        "from": "8801700999999",
                                        "id": "wamid.LEAKPROBE",
                                        "timestamp": "1700000000",
                                        "text": {"body": marker()},
                                        "type": "text",
                                    }
                                ],
                            },
                        }
                    ],
                }
            ],
        }
    ).encode()
    sig = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()

    tables = ("contacts", "messages", "lead_inbox", "deals", "dues_accounts")
    before = {t: count_where(admin, t, "true", {}) for t in tables}
    resp = client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": f"sha256={sig}"},
    )
    # PINNED actual: unknown channels are ACKED and ignored (Meta would retry
    # on 5xx — process_webhook logs and skips), so 200 with zero rows anywhere
    assert resp.status_code == 200, resp.text
    after = {t: count_where(admin, t, "true", {}) for t in tables}
    assert after == before, f"webhook created rows: {before} -> {after}"
    _absent(resp.json(), unknown_channel)


# ---------------------------------------------------------------------------
# Row 22 — forged tenant in body (04_TRD §4.2)
# ---------------------------------------------------------------------------


def test_row22_forged_tenant_in_body_never_b(boot_app, caplog):  # noqa: F811  (imported fixture, house pattern)
    client, admin, ids = boot_app
    a, b_tid, b_uid = _two_tenants(admin, ids, caplog, client)
    name = marker()

    resp = client.post(
        "/api/v1/contacts",
        json={"name": name, "tenant_id": str(b_tid)},
        headers=a["headers"],
    )
    # PINNED actual: ContactIn has no tenant_id field; pydantic ignores the
    # extra — the row is created under the JWT tid (A), never rejected
    assert resp.status_code == 200, resp.text
    cid = resp.json()["data"]["id"]
    ids["contacts"].append(cid)
    with admin.connect() as conn:
        tenant = conn.execute(
            text("SELECT tenant_id FROM contacts WHERE id = :i"), {"i": cid}
        ).scalar()
    assert str(tenant) == str(a["tid"])
    assert (
        count_where(
            admin, "contacts", "tenant_id = :t AND name = :n", {"t": str(b_tid), "n": name}
        )
        == 0
    )


# ---------------------------------------------------------------------------
# Policy level — the live no-GUC sweep + FORCE meta-check
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("table", TENANT_TABLES)
def test_no_guc_zero_rows(table, migrated_db, pg_engines):  # noqa: F811
    """CI-gate (a), per-table: the app role with NO app.tenant_id sees zero
    rows in every tenant-plane table. Residue-immune (RLS hides rows), so any
    nonzero count IS a missing or leaky policy — self-maintaining gate."""
    _admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        assert conn.execute(text(f"SELECT count(*) FROM {table}")).scalar() == 0


def test_no_guc_sweep_covers_live_schema(migrated_db, pg_engines):  # noqa: F811
    """Drift tripwire: the sweep list must equal the LIVE set of
    relrowsecurity tables — a new tenant table that skips the sweep fails
    here (collection time cannot query a not-yet-migrated CI database, so the
    param list is static and this runtime check keeps it honest)."""
    admin, _app = pg_engines
    with admin.connect() as conn:
        live = {
            r[0]
            for r in conn.execute(
                text(
                    "SELECT c.relname FROM pg_class c JOIN pg_namespace n "
                    "ON n.oid = c.relnamespace WHERE n.nspname = 'public' "
                    "AND c.relkind = 'r' AND c.relrowsecurity"
                )
            )
        }
    assert live == set(TENANT_TABLES), (
        f"sweep drift: missing={sorted(live - set(TENANT_TABLES))} "
        f"extra={sorted(set(TENANT_TABLES) - live)}"
    )


def test_all_rls_tables_are_forced(migrated_db, pg_engines):  # noqa: F811
    """FORCE meta-check: ENABLE without FORCE leaves rows visible to the table
    owner role — every relrowsecurity table must also be relforcerowsecurity."""
    admin, _app = pg_engines
    with admin.connect() as conn:
        unforced = conn.execute(
            text(
                "SELECT c.relname FROM pg_class c JOIN pg_namespace n "
                "ON n.oid = c.relnamespace WHERE n.nspname = 'public' "
                "AND c.relkind = 'r' AND c.relrowsecurity AND NOT c.relforcerowsecurity"
            )
        ).fetchall()
    assert not unforced, f"RLS enabled but not forced: {[r[0] for r in unforced]}"
