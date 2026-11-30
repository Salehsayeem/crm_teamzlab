"""App-surface regression (wave A1): every router module under app/api/v1
must have all of its routes mounted in app.main — a router can never
silently go unmounted again (the audit found 5 finished routers 404ing)."""

import importlib
import pkgutil

from fastapi import APIRouter

import app.api.v1 as v1_package
from app.main import app

_METHODS = ("GET", "POST", "PATCH", "DELETE", "PUT")


def test_every_router_module_is_mounted_in_openapi():
    spec = app.openapi()
    live = {
        (method.upper(), path)
        for path, operations in spec["paths"].items()
        for method in operations
    }
    missing: list[str] = []
    for mod_info in pkgutil.iter_modules(v1_package.__path__):
        module = importlib.import_module(f"app.api.v1.{mod_info.name}")
        for name, obj in vars(module).items():
            if not isinstance(obj, APIRouter):
                continue
            for route in obj.routes:
                for method in _METHODS:
                    if method not in getattr(route, "methods", set()):
                        continue
                    # route.path already carries the router prefix (FastAPI
                    # bakes it in at add_api_route time)
                    path = f"/api/v1{route.path}"
                    if (method, path) not in live:
                        missing.append(f"{mod_info.name}: {method} {path}")
    assert missing == [], "routers with unmounted routes: " + ", ".join(missing)
