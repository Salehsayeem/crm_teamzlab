# CLAUDE.md — Bikri CRM

WhatsApp-first sales CRM SaaS (Bangladesh first, global later). FastAPI + PostgreSQL + Celery backend · Next.js 15 + Tailwind + Framer Motion frontend. Multi-tenant (RLS), bn/en i18n, bKash/Nagad/Stripe billing.

## Read before any task — mandatory order

1. [docs/01_PRD.md](docs/01_PRD.md) — what we're building; **§5 Non-Goals is a hard wall**
2. [docs/02_AppFlow.md](docs/02_AppFlow.md) — routes, guards, action contracts, required states
3. [docs/03_UI_Spec.md](docs/03_UI_Spec.md) — design tokens (colors/type/motion) & component states
4. [docs/04_TRD.md](docs/04_TRD.md) — locked stack versions, folder structure, security constraints
5. [docs/05_Schema.md](docs/05_Schema.md) — DB schema, RLS contract, auth flow
6. [docs/06_Plan.md](docs/06_Plan.md) — the task ledger; find your task here

Deep background (read when the 6 docs don't answer "why"): [docs/BRS.md](docs/BRS.md), [docs/SRS.md](docs/SRS.md), [docs/TECHNICAL_DESIGN.md](docs/TECHNICAL_DESIGN.md), [docs/RESEARCH.md](docs/RESEARCH.md). Precedence: SRS > 01_PRD distillations; flag conflicts in chat — never resolve silently.

## After every completed task — non-optional

Update [docs/06_Plan.md](docs/06_Plan.md): tick the checkbox, append `→ done <note> (<commit>)` on the task line, commit. The plan file is the single progress ledger. Skipping this breaks the next session.

## Commands

```bash
make dev            # docker compose up (pg, redis, minio, mailhog, api, worker, beat, frontend)
make test           # pytest + vitest
make e2e            # playwright
make lint           # ruff + mypy + eslint + tsc
make migrate        # alembic upgrade head
make client         # regenerate TS api client from OpenAPI
```

## Hard rules (violating any = wrong implementation)

1. **Tenant isolation:** every DB transaction runs `SET LOCAL app.tenant_id` from the JWT `tid` — session-level `SET` forbidden (transaction pooling pinned, 04_TRD §4.3). Tenant never comes from client input. Never query tenant tables outside the scoped repository/task base.
2. **Money:** `NUMERIC`/`Decimal` only, never float; balance derived (`total − Σ payments`), never stored; overpayment guarded by the DB trigger.
3. **Versions:** majors/minors in 04_TRD §1 are locked; no dependency addition/major bump without updating 04_TRD first and noting it in 06_Plan.
4. **i18n:** every user-visible string in `messages/bn.json` + `en.json` (same commit, CI checks parity). No hardcoded digits for money — use `formatMoney`/numerals utils.
5. **Motion:** animations only via `components/motion/` primitives (03_UI_Spec §4 durations); `transform/opacity` only; never break reduced-motion.
6. **API:** frontend calls go through the generated client in `lib/api` — no hand-written fetch. OpenAPI is the contract source.
7. **Non-goals:** if a task implies something in 01_PRD §5 (email sync, multi-currency, AI copilots, native apps, …), stop and surface the conflict.
8. **Tests:** money/security/permission logic ships with table-driven tests in the same commit; tenant-leak tests are CI-blocking.
9. **Migrations:** never edit an applied Alembic migration; expand-contract for changes.
10. **Secrets:** env only. Nothing sensitive in logs, client bundles, or fixtures committed to git.
11. UI states: every screen ships loading (skeleton >300ms) / empty (teaching copy) / error / permission-denied — all four, in both languages.
12. Don't claim uptime SLAs or unshipped features in any user-facing copy (BRS §11.7, TECH §14.9).
