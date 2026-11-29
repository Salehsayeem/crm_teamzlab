# Bikri — WhatsApp-first sales CRM

Product docs live in [docs/](docs/README.md): start at `docs/01_PRD.md`; the task ledger is `docs/06_Plan.md`.

## Run locally on Windows

### Requirements

- Windows 10/11.
- Python 3.12 available as `py -3.12` (Python Launcher installed).
- Node.js 22 LTS (for the frontend dev server).
- A local PostgreSQL 16+ running on `localhost:5432` (user `postgres`, database `crm_teamzlab` — the startup script creates the database and roles it needs).
- Docker Desktop is OPTIONAL: it is only needed for the full containerized stack (`docker\docker-compose.local.yml`). The default `start.bat` flow runs everything natively and never touches Docker.

### One-click startup

Double-click [`start.bat`](start.bat) from the project root. It checks the prerequisites, creates the backend virtual environment if needed, installs backend requirements, starts PostgreSQL and Redis, applies database migrations, then builds and starts the full Compose stack. Once the frontend and API respond, it opens the app in your browser.

The local stack uses development-only credentials and a development JWT secret; do not use these defaults outside local development.

### Open services

- App: <http://localhost:3000>
- API docs: <http://localhost:8000/docs>
- API health: <http://localhost:8000/healthz>
- MailHog: <http://localhost:8025>
- MinIO console: <http://localhost:9001> (`bikri` / `bikri-minio`)

### Manual startup (native, no Docker)

From the project root, run these commands in PowerShell:

```powershell
py -3.12 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
$env:DATABASE_URL = "postgresql+psycopg://postgres:postgres@localhost:5432/crm_teamzlab"
Push-Location backend
try { .\.venv\Scripts\python.exe -m alembic upgrade head } finally { Pop-Location }
```

Then start the API and the web dev server in two terminals:

```powershell
# terminal 1 — API
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# terminal 2 — web
cd frontend
npm install
npm run dev
```

Stop the services by closing the two terminals (`Ctrl+C` in each).

### Optional: full containerized stack

If you prefer the whole stack in containers (PostgreSQL, Redis, MinIO, API, worker, beat, frontend), install Docker Desktop, start it, then:

```powershell
docker compose -f docker\docker-compose.local.yml up --build -d
```

Stop the stack with:

```powershell
docker compose -f docker\docker-compose.local.yml down
```

The database, Redis, and MinIO data are stored in Docker volumes and remain after stopping the stack. To also remove local stack data, run `docker compose -f docker\docker-compose.local.yml down -v`.

## Development checks

```bash
make test    # pytest + vitest
make lint    # ruff + mypy + eslint + tsc
```
