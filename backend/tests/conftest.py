import os

# JWT secret is env-only (hard rule 10); tests and CI set it here before imports
os.environ.setdefault("JWT_SECRET", "test-secret")

import app.models  # noqa: E402,F401 — registers all models on Base.metadata
