"""Error-envelope completeness: DBAPIError maps into the envelope, not a 500."""


def test_dbapi_error_maps_to_envelope_409():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from psycopg.errors import ForeignKeyViolation
    from sqlalchemy.exc import IntegrityError

    from app.core.responses import install_exception_handlers

    app = FastAPI()
    install_exception_handlers(app)

    @app.get("/boom")
    def boom():
        raise IntegrityError("stmt", {}, ForeignKeyViolation("fk"))

    client = TestClient(app)
    resp = client.get("/boom")
    assert resp.status_code == 409
    assert resp.json()["ok"] is False
    assert resp.json()["error"]["code"] == "ERR_CONFLICT"
