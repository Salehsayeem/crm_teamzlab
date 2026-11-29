from fastapi.testclient import TestClient


def test_healthz_returns_ok() -> None:
    # healthz: no auth, no DB (04_TRD §6)
    from app.main import app

    client = TestClient(app)
    resp = client.get("/healthz")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
