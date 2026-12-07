"""Local e2e backend boot (P3.5 e2e signup happy path).

backend/ is contract-frozen, so this wrapper lives in e2e/ and does three
infra-only things: (1) loads backend/.env (DB URL + JWT_SECRET) into the
environment — the app therefore runs under the normal bikri_app (NOBYPASSRLS)
role, (2) runs uvicorn with cwd=backend, (3) adds root INFO logging —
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

# A script's sys.path[0] is the script dir, so "app.main" needs the backend dir.
sys.path.insert(0, str(BACKEND_DIR))

import uvicorn  # noqa: E402 (after env/logging setup)

# BACKEND_PORT (P4.3 precedent): an unrelated app can hold :3000/:8000 on a
# dev machine, so the derived local config boots the backend elsewhere.
# Default stays 8000 — the committed playwright.config.ts is untouched.
uvicorn.run(
    "app.main:app",
    host="127.0.0.1",
    port=int(os.environ.get("BACKEND_PORT", "8000")),
    log_level="info",
)
