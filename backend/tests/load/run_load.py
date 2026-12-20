"""Orchestrate P4.8 k6 load test against a dedicated uvicorn boot (`e2e/backend-server.py`).

1. Boots uvicorn via e2e/backend-server.py on a free port (default 8015) pointed at bikri_load.
2. Runs one live OTP bootstrap (POST /auth/otp/request -> read log -> POST /auth/otp/verify)
   per brief §Auth to confirm the full auth path works without hitting the 5/min/IP limit.
3. Executes k6 against backend/tests/load/k6_load.js.
4. Stops uvicorn cleanly.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BACKEND_DIR = ROOT / "backend"
E2E_DIR = ROOT / "e2e"
K6_BIN = os.environ.get("K6_BIN", r"C:\Program Files\k6\k6.exe")
PORT = int(os.environ.get("BACKEND_PORT", "8015"))
SMOKE = "--smoke" in sys.argv


def wait_healthz(base: str, proc: subprocess.Popen[bytes]) -> None:
    for _ in range(60):
        if proc.poll() is not None:
            raise RuntimeError(f"uvicorn exited prematurely with {proc.returncode}")
        try:
            with urllib.request.urlopen(f"{base}/healthz", timeout=2) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.5)
    raise RuntimeError("uvicorn /healthz timeout")


def verify_otp_bootstrap(base: str, log_path: Path) -> None:
    phone = "+8801711000099"
    req = urllib.request.Request(
        f"{base}/api/v1/auth/otp/request",
        data=json.dumps({"target": phone, "purpose": "signup"}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        assert r.status == 200
    time.sleep(0.3)
    log_text = log_path.read_text(encoding="utf-8", errors="replace")
    m = re.findall(rf"SMS to {re.escape(phone)}: (\d{{6}})", log_text)
    if not m:
        raise RuntimeError("OTP code not found in backend log")
    code = m[-1]
    vreq = urllib.request.Request(
        f"{base}/api/v1/auth/otp/verify",
        data=json.dumps(
            {
                "target": phone,
                "purpose": "signup",
                "code": code,
                "workspace_name": "Bootstrap WS",
            }
        ).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(vreq, timeout=5) as r:
        assert r.status == 200
    print(f"[bootstrap] OTP request+verify OK for {phone}")


def main() -> int:
    tokens_path = Path(os.environ.get("TEMP", "/tmp")) / "bikri_load_tokens.json"
    if not tokens_path.exists():
        raise SystemExit(f"Missing tokens file: {tokens_path} (run seed_load_db.py first)")

    env = os.environ.copy()
    env.setdefault(
        "DATABASE_URL",
        "postgresql+psycopg://bikri_test_admin:app@127.0.0.1:5432/bikri_load",
    )
    env.setdefault(
        "APP_DATABASE_URL",
        "postgresql+psycopg://bikri_app:app@127.0.0.1:5432/bikri_load",
    )
    env.setdefault("JWT_SECRET", "load-test-jwt-secret")
    env["BACKEND_PORT"] = str(PORT)

    log_path = Path(os.environ.get("TEMP", "/tmp")) / "bikri_load_backend.log"
    base = f"http://127.0.0.1:{PORT}"
    py = str(BACKEND_DIR / ".venv" / "Scripts" / "python.exe")

    with log_path.open("wb") as logf:
        proc = subprocess.Popen(
            [py, str(E2E_DIR / "backend-server.py")],
            cwd=str(BACKEND_DIR),
            env=env,
            stdout=logf,
            stderr=subprocess.STDOUT,
        )
        try:
            wait_healthz(base, proc)
            verify_otp_bootstrap(base, log_path)
            k6_env = env.copy()
            k6_env["BASE_URL"] = base
            k6_env["TOKENS_PATH"] = str(tokens_path)
            k6_env["SMOKE"] = "1" if SMOKE else "0"
            res = subprocess.run(
                [K6_BIN, "run", str(BACKEND_DIR / "tests" / "load" / "k6_load.js")],
                env=k6_env,
            )
            return res.returncode
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == "__main__":
    raise SystemExit(main())
