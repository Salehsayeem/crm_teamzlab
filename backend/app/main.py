from fastapi import FastAPI

app = FastAPI(title="Bikri API", version="0.1.0")


@app.get("/healthz")
def healthz() -> dict[str, str]:
    # uptime probe: no auth, no DB (04_TRD §6)
    return {"status": "ok"}
