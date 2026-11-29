import asyncio
import os
import sys

# psycopg3 async requires a selector loop on Windows (ProactorEventLoop unsupported)
if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

# JWT secret is env-only (hard rule 10); tests and CI set it here before imports
os.environ.setdefault("JWT_SECRET", "test-secret")

import app.models  # noqa: E402,F401 — registers all models on Base.metadata
