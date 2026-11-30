COMPOSE := docker compose -f docker/docker-compose.local.yml

.PHONY: dev stop test lint migrate seed client

dev:
	$(COMPOSE) up --build -d

stop:
	$(COMPOSE) down

test:
	cd backend && .venv/Scripts/python.exe -m pytest
	cd frontend && corepack pnpm test

lint:
	cd backend && .venv/Scripts/python.exe -m ruff check .
	cd backend && .venv/Scripts/python.exe -m mypy app
	cd frontend && corepack pnpm lint
	cd frontend && corepack pnpm typecheck

migrate:
	cd backend && .venv/Scripts/python.exe -m alembic upgrade head

seed:
	cd backend && .venv/Scripts/python.exe -m scripts.seed

client:
	cd backend && .venv/Scripts/python.exe -c "from app.main import app; import sys, json; json.dump(app.openapi(), sys.stdout)" > ../frontend/lib/api/openapi.json
	cd frontend && corepack pnpm exec openapi-typescript lib/api/openapi.json -o lib/api/schema.d.ts
