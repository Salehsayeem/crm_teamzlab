from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.auth import router as auth_router
from app.api.v1.members import router as members_router
from app.core.config import get_settings
from app.core.responses import install_exception_handlers

app = FastAPI(title="Bikri API", version="0.1.0")
install_exception_handlers(app)
app.include_router(auth_router, prefix="/api/v1")
app.include_router(members_router, prefix="/api/v1")

# CORS allowlist — never wildcard with credentials (04_TRD §4.9)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_allow_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/healthz")
def healthz() -> dict[str, str]:
    # uptime probe: no auth, no DB (04_TRD §6)
    return {"status": "ok"}
