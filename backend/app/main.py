from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.activities import router as activities_router
from app.api.v1.audit import router as audit_router
from app.api.v1.auth import router as auth_router
from app.api.v1.billing import router as billing_router
from app.api.v1.contacts import router as contacts_router
from app.api.v1.dashboard import router as dashboard_router
from app.api.v1.dues import router as dues_router
from app.api.v1.files import router as files_router
from app.api.v1.inbox import inbox_router, messages_router
from app.api.v1.members import router as members_router
from app.api.v1.pipelines import deals_router, pipelines_router
from app.api.v1.push import router as push_router
from app.api.v1.views import router as views_router
from app.api.v1.webhooks import router as webhooks_router
from app.api.v1.workspace import router as workspace_router
from app.core.config import get_settings
from app.core.ratelimit import user_rate_limit
from app.core.responses import install_exception_handlers

app = FastAPI(title="Bikri API", version="0.1.0")
install_exception_handlers(app)
app.include_router(auth_router, prefix="/api/v1")
app.include_router(members_router, prefix="/api/v1")
app.include_router(contacts_router, prefix="/api/v1")
app.include_router(pipelines_router, prefix="/api/v1")
app.include_router(deals_router, prefix="/api/v1")
app.include_router(activities_router, prefix="/api/v1")
app.include_router(dues_router, prefix="/api/v1")
app.include_router(audit_router, prefix="/api/v1")
app.include_router(billing_router, prefix="/api/v1")
app.include_router(dashboard_router, prefix="/api/v1")
app.include_router(files_router, prefix="/api/v1")
app.include_router(push_router, prefix="/api/v1")
app.include_router(webhooks_router, prefix="/api/v1")
app.include_router(workspace_router, prefix="/api/v1")
app.include_router(inbox_router, prefix="/api/v1")
app.include_router(messages_router, prefix="/api/v1")
app.include_router(views_router, prefix="/api/v1")

# per-user API rate limit (04_TRD §4.6 / SRS NFR-10) — added BEFORE CORS so
# CORS stays outermost and 429s still carry CORS headers
app.middleware("http")(user_rate_limit)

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
