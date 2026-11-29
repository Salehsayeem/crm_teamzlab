"""P2.10 activities API contract — router on a local FastAPI app
(test_tenant_leak pattern; NOT wired into main.py). DB flows run in CI (R-P06).
"""

import uuid
from collections.abc import AsyncIterator
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_session

CONTACT = str(uuid.uuid4())


def _claims(role: str) -> TenantClaims:
    return TenantClaims(sub=uuid.uuid4(), tid=uuid.uuid4(), role=role)


def _make_app(role: str) -> TestClient:
    from app.api.v1 import activities as activities_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(activities_mod.router, prefix="/api/v1")
    claims = _claims(role)

    async def fake_claims() -> TenantClaims:
        return claims

    async def fake_session() -> AsyncIterator[None]:
        yield None

    app.dependency_overrides[get_claims] = fake_claims
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def _task_payload(**extra: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "type": "task",
        "subject": "Call back about the order",
        "contact_id": CONTACT,
    }
    payload.update(extra)
    return payload


def test_viewer_cannot_create(monkeypatch):
    from app.services import activities_service

    async def boom(*args: Any, **kwargs: Any) -> dict[str, Any]:
        raise AssertionError("service must not run for a gated role")

    monkeypatch.setattr(activities_service, "create", boom)
    resp = _make_app("viewer").post("/api/v1/activities", json=_task_payload())
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_member_create_contact_linked(monkeypatch):
    from app.services import activities_service

    async def fake_create(session: Any, tid: Any, sub: Any, payload: Any) -> dict:
        return {
            "id": "act-1",
            "type": payload.type,
            "subject": payload.subject,
            "assignee_id": str(sub),
        }

    monkeypatch.setattr(activities_service, "create", fake_create)
    resp = _make_app("member").post("/api/v1/activities", json=_task_payload())
    assert resp.status_code == 200
    assert resp.json() == {
        "ok": True,
        "data": {
            "id": "act-1",
            "type": "task",
            "subject": "Call back about the order",
            "assignee_id": resp.json()["data"]["assignee_id"],
        },
    }


def test_member_create_deal_linked_allowed(monkeypatch):
    from app.services import activities_service

    async def fake_create(session: Any, tid: Any, sub: Any, payload: Any) -> dict:
        return {"id": "act-2", "deal_id": str(payload.deal_id)}

    monkeypatch.setattr(activities_service, "create", fake_create)
    resp = _make_app("member").post(
        "/api/v1/activities", json=_task_payload(contact_id=None, deal_id=CONTACT)
    )
    assert resp.status_code == 200
    assert resp.json()["ok"] is True


def test_member_create_without_link_is_422(monkeypatch):
    # gate passes (deals.write when no contact); the service's link check fires
    from app.services import activities_service
    from app.services.activities_service import validate_link

    async def fake_create(session: Any, tid: Any, sub: Any, payload: Any) -> dict:
        validate_link(payload.contact_id, payload.deal_id)
        return {}

    monkeypatch.setattr(activities_service, "create", fake_create)
    resp = _make_app("member").post(
        "/api/v1/activities", json=_task_payload(contact_id=None, deal_id=None)
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_LINK_REQUIRED"


def test_viewer_can_read_today(monkeypatch):
    from app.services import activities_service

    async def fake_today(session: Any, tid: Any, sub: Any, now: Any) -> list[dict]:
        return [{"id": "act-9", "overdue": True}]

    monkeypatch.setattr(activities_service, "today", fake_today)
    resp = _make_app("viewer").get("/api/v1/activities/today")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": [{"id": "act-9", "overdue": True}]}


def test_today_endpoint_runs_exactly_one_query():
    # 04_TRD §5 no-N+1: query-count assertion on the hot Today endpoint
    from app.api.v1 import activities as activities_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(activities_mod.router, prefix="/api/v1")

    class _Result:
        def scalars(self) -> "_Result":
            return self

        def all(self) -> list:
            return []

    class _CountingSession:
        def __init__(self) -> None:
            self.executes = 0

        async def execute(self, _stmt: Any) -> _Result:
            self.executes += 1
            return _Result()

    spy = _CountingSession()
    claims = _claims("owner")

    async def fake_claims() -> TenantClaims:
        return claims

    async def fake_session() -> AsyncIterator[_CountingSession]:
        yield spy

    app.dependency_overrides[get_claims] = fake_claims
    app.dependency_overrides[tenant_session] = fake_session

    with TestClient(app) as client:
        resp = client.get("/api/v1/activities/today")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": []}
    assert spy.executes == 1


def test_done_and_undo_routes(monkeypatch):
    from app.services import activities_service

    aid = uuid.uuid4()

    async def fake_done(session: Any, tid: Any, activity_id: Any) -> dict:
        return {"id": str(activity_id), "status": "done"}

    async def fake_undo(session: Any, tid: Any, activity_id: Any) -> dict:
        return {"id": str(activity_id), "status": "open"}

    monkeypatch.setattr(activities_service, "done", fake_done)
    monkeypatch.setattr(activities_service, "undo", fake_undo)
    client = _make_app("member")
    assert client.post(f"/api/v1/activities/{aid}/done").json() == {
        "ok": True,
        "data": {"id": str(aid), "status": "done"},
    }
    assert client.post(f"/api/v1/activities/{aid}/undo").json() == {
        "ok": True,
        "data": {"id": str(aid), "status": "open"},
    }


def test_patch_and_delete_routes(monkeypatch):
    from app.services import activities_service

    aid = uuid.uuid4()

    async def fake_update(session: Any, tid: Any, activity_id: Any, patch: Any) -> dict:
        return {"id": str(activity_id), "subject": patch.subject or ""}

    async def fake_delete(session: Any, tid: Any, activity_id: Any) -> dict:
        return {"id": str(activity_id), "deleted": True}

    monkeypatch.setattr(activities_service, "update", fake_update)
    monkeypatch.setattr(activities_service, "delete", fake_delete)
    client = _make_app("member")
    assert client.patch(
        f"/api/v1/activities/{aid}", json={"subject": "renamed"}
    ).json()["ok"]
    assert client.delete(f"/api/v1/activities/{aid}").json() == {
        "ok": True,
        "data": {"id": str(aid), "deleted": True},
    }


def test_service_404_maps_to_err_envelope(monkeypatch):
    from app.services import activities_service

    async def fake_get(session: Any, tid: Any, activity_id: Any) -> dict:
        raise ApiError("ERR_NOT_FOUND", "activity not found", 404)

    monkeypatch.setattr(activities_service, "get", fake_get)
    resp = _make_app("member").get(f"/api/v1/activities/{uuid.uuid4()}")
    assert resp.status_code == 404
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_NOT_FOUND", "message": "activity not found"},
    }


def test_unknown_type_is_422_validation():
    resp = _make_app("member").post(
        "/api/v1/activities", json=_task_payload(type="email")
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"
