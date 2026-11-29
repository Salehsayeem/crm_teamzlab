# Bikri — WhatsApp-first sales CRM

Product docs live in [docs/](docs/README.md): start at `docs/01_PRD.md`; the task ledger is `docs/06_Plan.md`.

```bash
make dev     # docker compose stack (pg, redis, minio, mailhog, api, worker, beat, frontend)
make test    # pytest + vitest
make lint    # ruff + mypy + eslint + tsc
```

`make dev` requires Docker Desktop. Backend venv: `cd backend && python -m venv .venv && .venv/Scripts/pip install -r requirements.txt` (Windows).
