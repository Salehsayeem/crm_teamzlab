# 04 — Technical Requirements Document (TRD): Locked Stack & Constraints

Distilled from TECHNICAL_DESIGN.md for agent execution. **Versions:** majors/minors below are locked; exact patch versions are fixed in lockfiles at scaffold (Phase 0) and must not drift. Bumping any major/minor requires editing this doc first, with a founder-visible note in 06_Plan.md.

---

## 1. Locked Stack

| Layer | Technology | Locked version | Notes |
|---|---|---|---|
| Language (BE) | Python | **3.12.x** | |
| API framework | FastAPI | **0.115+** (pin exact at scaffold) | Pydantic **v2** only |
| ORM | SQLAlchemy | **2.0.x** (2.0-style, no legacy Query API) | |
| Migrations | Alembic | **1.13+** | expand-contract; never edit applied migrations |
| DB | PostgreSQL | **16.x** | RLS on (05_Schema §3) |
| DB driver | psycopg | **3.x** | async |
| Queue/cache | Redis | **7.4.x** | broker + rate-limit + idempotency |
| Tasks | Celery | **5.4.x** | queues: default/messaging/sync/reminders (TECH §6) |
| Runtime (FE) | Node | **22 LTS** | pnpm as package manager |
| Framework | Next.js | **15.x, App Router** | TypeScript **strict** |
| React | React | **19.x** | |
| Styling | Tailwind CSS | **4.x** | tokens as CSS vars (03_UI_Spec) |
| Components | shadcn/ui | pinned via lockfile + `components.json` | Radix primitives underneath |
| Animation | Framer Motion | **11.x** | primitives wrapper only (03_UI_Spec §4) |
| Server state | TanStack Query | **5.x** | optimistic updates for board moves |
| UI-local state | Zustand | **5.x** | theme, drag state — nothing else |
| i18n | next-intl | latest compatible with Next 15 (pin at scaffold) | bn/en catalogs, CI completeness check |
| Forms | react-hook-form + zod | RHF 7.x / zod 3.x | zod schemas shared conceptually with BE Pydantic |
| Tests | pytest 8.x · vitest 3.x · Playwright 1.4x | | |
| Load test | k6 | **2.4.0** (native binary, P4.8 per controller Path A) | standalone host binary (`windows/amd64`), not bundled into app |
| A11y audit (E2E) | @axe-core/playwright | **4.10.1** (exact, P4.7 per R-D9) | devDependency of `e2e/` only, never bundled; runs axe-core 4.10.3 over the locked Playwright 1.49.1 (peer range `playwright-core >= 1.0.0`) |
| Lint/types | ruff · mypy 1.x · eslint 9.x | | fail CI |
| Charts | Recharts 2.x | | funnel + dashboard only |

### 1.1 Exact pins (locked at Phase 0 — P0.5; bump = edit this doc first)

**Backend (`backend/requirements.txt`):** fastapi 0.115.6 · uvicorn[standard] 0.34.0 · pydantic 2.10.4 · pydantic-settings 2.7.1 · sqlalchemy 2.0.36 · alembic 1.14.0 · psycopg[binary] 3.2.3 · celery 5.4.0 · redis 5.2.1 · pyjwt 2.10.1 · argon2-cffi 23.1.0 (P1.5, per §4.1) · pytest 8.3.4 · httpx 0.28.1 · ruff 0.8.6 · mypy 1.14.1

**Frontend (`frontend/package.json` + `pnpm-lock.yaml`):** next 15.1.3 · react/react-dom 19.0.0 · tailwindcss + @tailwindcss/postcss 4.0.9 (4.0.0 scanner incompatible with Node 24 — ledger ruling R-P01) · typescript 5.7.3 · eslint 9.17.0 + eslint-config-next 15.1.3 · vitest 3.0.5 · @tanstack/react-query 5.62.16 · framer-motion 11.15.0 · zustand 5.0.2 · react-hook-form 7.54.2 · zod 3.24.1 · next-intl 3.26.3 · recharts 2.15.0 · pnpm 9.15.0 (packageManager, via corepack)

**E2E (`e2e/pnpm-lock.yaml`):** @playwright/test 1.49.1 · @axe-core/playwright 4.10.1 (P4.7 per R-D9; bundles axe-core 4.10.3)

**Load testing (host binary, P4.8 Path A):** k6 v2.4.0 (`go1.26.11`, `windows/amd64`)

**Wave-3 dependency rulings (R-P20, controller-approved 2026-11-30):** boto3 (MinIO/S3 client, P2.13) · stripe (global card billing, P2.16) · pywebpush (PWA push, P2.17) — implementers pin exact versions in backend/requirements.txt in the same commit; mypy overrides per untyped SDK follow the celery precedent. bKash/Nagad stay on httpx (no SDK exists).

**Frontend API-client ruling (R-P21, controller-approved 2026-11-30):** openapi-typescript 7.13.0 (codegen, devDependency) + openapi-fetch 0.17.0 (runtime client, dependency) — P3.3; OpenAPI stays the single contract source (CLAUDE.md rule 6), generated output committed under `frontend/lib/api/` and drift-checked in CI (`make client` regenerates; `git diff --exit-code` fails CI on drift).

---

## 2. Repo & Folder Structure (monorepo)

```
crm/
├── CLAUDE.md  ·  .cursorrules
├── docs/            # 00–06 numbered docs + BRS/SRS/RESEARCH/TECHNICAL_DESIGN
├── backend/
│   ├── app/
│   │   ├── main.py
│   │   ├── core/          # config, security (jwt/argon2), deps, tenant context
│   │   ├── db/            # session, base repository (tenant-scoped), alembic/
│   │   ├── models/        # SQLAlchemy models (mirror 05_Schema)
│   │   ├── schemas/       # Pydantic request/response
│   │   ├── api/v1/        # routers: auth, contacts, companies, pipelines, stages,
│   │   │                  # deals, activities, messages, dues, payments, imports,
│   │   │                  # reports, members, billing, webhooks, audit, files
│   │   ├── services/      # business logic; money & permissions live HERE
│   │   ├── integrations/  # whatsapp.py, bkash.py, nagad.py, stripe.py, sms.py
│   │   └── tasks/         # celery tasks per queue
│   ├── tests/             # unit + api (pytest+httpx, real PG for RLS tests)
│   └── pyproject.toml
├── frontend/
│   ├── app/               # routes per 02_AppFlow §2  (marketing)/(app)/auth
│   ├── components/
│   │   ├── ui/            # shadcn — do not hand-edit primitives
│   │   ├── motion/        # Fade, Press, Sheet primitives (03_UI_Spec §4)
│   │   └── features/      # kanban/, today/, inbox/, dues/, contacts/
│   ├── lib/               # api client (generated), formatMoney/numerals, query client
│   ├── messages/          # bn.json, en.json  (keys must match 1:1)
│   └── package.json
├── e2e/                   # Playwright golden paths (TECH §12)
├── docker/                # compose files: local (api, worker, beat, pg, redis, minio, mailhog)
└── .github/workflows/     # ci.yml
```

## 3. Third-Party APIs (contract surface)

| Provider | Surface | Version pin | Constraints |
|---|---|---|---|
| WhatsApp Cloud API | webhooks + messages + templates | Graph API version pinned in config at integration | inbound webhook `X-Hub-Signature-256` verified; `wa_message_id` idempotency; templates pre-approved (SRS §8.2) |
| bKash | Tokenized Checkout (grant/create/execute) | sandbox first | idempotent callbacks; amount re-verified server-side |
| Nagad | merchant API | same | behind the same `PaymentProvider` interface as bKash |
| Stripe | Billing + Checkout + portal | API version date-pinned | global tier only |
| SMS (OTP) | generic adapter | any BD aggregator | abstracted `SmsProvider` — swap without touching auth code |
| Email (system) | Resend or SES | n/a | transactional only (not the M3 email-sync feature) |
| Google (M3) | Gmail API + Calendar | restricted scopes | **OAuth verification + CASA assessment has multi-week lead time — start before M3** (TECH §14.8) |

## 4. Security Constraints (non-negotiable; sourced TECH §7)

1. Passwords: **argon2id**. Sessions: 15-min access JWT + 30-day refresh with rotation; refresh reuse → revoke whole family.
2. **JWT claims:** `sub` (user), `tid` (workspace/tenant), `role`. Tenant is **never** taken from request body/query/headers.
3. **RLS runtime contract:** app sets `SET LOCAL app.tenant_id = '<uuid>'` **inside every transaction** (session-level `SET` is forbidden — pgbouncer leak, TECH §14.7). **Pooling mode is pinned: transaction pooling**, configured in deploy config, not implementer choice. RLS + `SET LOCAL` pattern is in 05_Schema §3 and tested per-resource.
4. Webhooks in: signature verify before parse; payments: provider signature + amount re-verification against our record.
5. Uploads: MIME sniff, 10MB cap, private bucket, signed URLs ≤15 min.
6. Rate limits: 60 req/min/user; login 5/min/IP with lockout backoff (Redis token bucket).
7. Secrets: env only / docker secrets. No secrets in DB, logs, or client bundles.
8. OWASP ASVS L1 checklist gate before each release; pip-audit + npm audit in CI.
9. CORS: allowlist (`app domain` + localhost dev); no wildcard with credentials.

## 5. Performance Budgets (NFR-01; enforced in CI where measurable)

- API p95 < 300ms CRUD; dashboard aggregate < 1.5s.
- App route JS ≤ 200KB gz; marketing LCP < 2s; app LCP < 2.5s mid-range Android/3G.
- Kanban virtualizes beyond 200 deals (TECH §8).
- No N+1s: repository layer uses explicit `selectinload`; lint via test assertion on query count for hot endpoints (contacts list, today, dashboard).

## 6. Environments & CI

- `local`: docker compose (pg, redis, minio, mailhog, api, worker, beat, frontend). `staging`: staging.bikri.app, seeded. `prod`: tag-gated.
- CI order: ruff+eslint → mypy+tsc → pytest/vitest → Playwright smoke → images. OpenAPI → TS client generation runs in CI; **hand-written fetch calls are forbidden** in frontend (`lib/api` only).
- Deploys: alembic upgrade in deploy step; prod manual gate.
- Backups: managed PG daily + WAL (PITR, minute-level RPO); quarterly restore drill (TECH §14.9: RTO unmeasured until first drill).
- Observability: Sentry both sides; JSON logs; `/healthz` (no auth, no DB); alerts → founder WhatsApp.
- **No uptime SLA in any user-facing copy until M3+** (TECH §14.9).

## 7. TRD Limitations

1. Patch versions intentionally unpinned in prose — lockfiles at Phase 0 are the exact registry; this doc governs majors/minors only.
2. Payment provider docs (bKash/Nagad) change without notice; integration tasks include "re-read current official docs" as a step.
3. SMS aggregator choice is open until bKash merchant onboarding lands (BRS Phase 0) — the adapter pattern (§3) exists precisely so this stays cheap.
