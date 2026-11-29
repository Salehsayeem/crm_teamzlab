COMPOSE := docker compose -f docker/docker-compose.local.yml

.PHONY: dev stop test lint migrate client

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

client:
	@echo "client generation lands with P3.3 (OpenAPI -> lib/api)"
