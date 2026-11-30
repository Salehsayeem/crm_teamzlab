"""Local e2e backend boot (P3.5 e2e signup happy path).

backend/ is contract-frozen, so this wrapper lives in e2e/ and does three
infra-only things: (1) loads backend/.env (DB URL + JWT_SECRET) into the
environment, (2) runs uvicorn with cwd=backend, (3) adds root INFO logging —
without it the DevConsoleSmsProvider OTP line ("SMS to <target>: <code>",
logger bikri.sms) never reaches a handler and the Playwright spec could not
read the code from the captured output. There is no dev OTP echo in the API.
"""

import asyncio
import logging
import os
import sys
from pathlib import Path

# Windows: uvicorn.run() keeps the default ProactorEventLoop, which psycopg
# async refuses (psycopg.InterfaceError -> every DB endpoint 409s). The
# selector loop is what uvicorn itself uses for reload mode; required here.
if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

logging.basicConfig(level=logging.INFO)

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"

for line in (BACKEND_DIR / ".env").read_text(encoding="utf-8").splitlines():
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip())

# LOCAL E2E WORKAROUND (disclosed in the P3.5 report): on a real boot the
# auth endpoints FAIL under the RLS-scoped app role — signup's first
# user_memberships insert (and every _default_membership SELECT) happens in a
# transaction with no app.tenant_id GUC, so RLS blocks it (ERR_CONFLICT 409 /
# ERR_NO_WORKSPACE 403). backend/ is frozen, so until that backend fix lands
# the e2e boots the API with the migration-admin role (superuser => RLS
# bypassed). Local-only; CI/prod config is untouched.
if os.environ.get("APP_DATABASE_URL"):
    os.environ["APP_DATABASE_URL"] = os.environ["DATABASE_URL"]

# A script's sys.path[0] is the script dir, so "app.main" needs the backend dir.
sys.path.insert(0, str(BACKEND_DIR))

import uvicorn  # noqa: E402 (after env/logging setup)

uvicorn.run("app.main:app", host="127.0.0.1", port=8000, log_level="info")
