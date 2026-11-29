# Technical Design Document

**Project:** Bikri — Sales CRM SaaS
**Version:** 1.0 · 29 Nov 2026
**Related docs:** [SRS.md](SRS.md) · [BRS.md](BRS.md) · [RESEARCH.md](RESEARCH.md)

---

## 1. Architecture Overview

```mermaid
flowchart LR
    subgraph Client
        PWA[PWA / Next.js app\nbn·en]
    end
    subgraph Backend[FastAPI monolith]
        API[REST API /api/v1]
        WS[Webhook receivers\nWhatsApp · bKash · Stripe]
        JOBS[Celery workers]
    end
    PG[(PostgreSQL\nshared schema, tenant_id)]
    RD[(Redis\nqueue · cache)]
    S3[(Object storage\nattachments · receipts)]
    META[WhatsApp Cloud API]
    PAY[bKash / Nagad / Stripe]
    MAIL[Gmail·Outlook·SMTP]

    PWA -->|JWT| API
    API --> PG
    API --> RD
    JOBS --> RD
    JOBS --> PG
    JOBS --> META
    JOBS --> MAIL
    WS --> API
    API --> PAY
    API --> S3
```

**Decisions:**
- **Modular monolith, not microservices.** One deployable FastAPI app; Celery for async. One VPS + managed Postgres at launch. Split later only if proven necessary (YAGNI).
- **API-first:** the frontend consumes the same public API we expose (FR-906). No private back-channels.
- **Webhook receivers are idempotent** (event-ID dedupe in Redis) — Meta retries aggressively.

## 2. Stack & Rationale

| Layer | Choice | Why (and what was rejected) |
|---|---|---|
| Backend framework | **FastAPI** (Python 3.12) | User requirement: Python. Async-native (WhatsApp webhooks, external calls), Pydantic validation = free request/response contracts, OpenAPI docs free. *Rejected: Django — heavier; its admin/ORM magic buys less than its conventions cost at this team size.* |
| ORM / DB | **SQLAlchemy 2.0 + PostgreSQL 16** | Battle-tested relational model fits CRM (relations, constraints, reporting SQL). Alembic migrations. |
| Queue/cache | **Redis 7 + Celery** | Standard Python stack. Used for: Celery broker, rate-limit counters, idempotency keys, session blacklist. |
| Frontend | **Next.js 15 (App Router) + TypeScript** | User requirement: React/Next/lightweight. App Router gives SSR landing pages (SEO: Bangla keywords) + client app in one repo. |
| UI system | **Tailwind CSS 4 + shadcn/ui** | Copy-paste components (no runtime dep), Radix primitives = accessible dialogs/menus for free (WCAG, SRS §4.5). |
| Animation | **Framer Motion** | Layout animations for Kanban drag, AnimatePresence for lists/modals; respects `prefers-reduced-motion` out of the box (SRS §4.4). |
| Data-fetch (client) | **TanStack Query** | Cache invalidation, optimistic updates for deal moves, retry/backoff for flaky BD networks. |
| i18n | **next-intl** (frontend) + JSON catalogs (backend emails/templates) | Type-checked keys; bn/en completeness CI check (SRS §7). |
| Auth | **JWT (short-lived) + refresh token rotation**, phone OTP via SMS provider | BD users authenticate by phone, not email. |
| Hosting | **Hetzner/DO VPS (Singapore region) + Docker Compose** → managed PG later | Singapore = lowest BD latency among reputable clouds. Compose at launch; k8s explicitly not until >10k workspaces. |
| Email (system) | Resend / SES | Transactional only. |

## 3. Multi-Tenancy

- **Shared schema, `tenant_id` column on every tenant table.** Simplest isolation that scales to our targets (SRS NFR-02).
- Enforcement in **three layers** (defense in depth):
  1. **JWT carries `tenant_id`**; the request context resolves it once, endpoints never accept tenant from client input.
  2. **PostgreSQL Row-Level Security**: `ALTER TABLE deals ENABLE ROW LEVEL SECURITY;` policy `tenant_id = current_setting('app.tenant_id')`. App sets the setting per connection/transaction. Even a forgotten WHERE clause cannot leak rows.
  3. **Scoped repository base class** in code: all queries built through it.
- Per-tenant secrets (WhatsApp tokens, OAuth tokens) encrypted envelope-style (KMS-style key per tenant, AES-GCM at rest) — SRS §4 of tech risk model.
- Plan limits (contact counts, seats) computed from DB counts, cached 60s.

## 4. Data Model (core tables)

```mermaid
erDiagram
    WORKSPACE ||--o{ USER_MEMBERSHIP : has
    USER ||--o{ USER_MEMBERSHIP : joins
    WORKSPACE ||--o{ CONTACT : owns
    WORKSPACE ||--o{ COMPANY : owns
    COMPANY ||--o{ CONTACT : employs
    WORKSPACE ||--o{ PIPELINE : owns
    PIPELINE ||--o{ STAGE : ordered-by
    PIPELINE ||--o{ DEAL : tracks
    CONTACT ||--o{ DEAL : party-to
    DEAL }o--|| STAGE : sits-in
    USER ||--o{ DEAL : owns
    DEAL ||--o{ ACTIVITY : has
    CONTACT ||--o{ MESSAGE : exchanges
    CHANNEL_ACCOUNT ||--o{ MESSAGE : carries
    CONTACT ||--o{ DUES_ACCOUNT : owes
    DUES_ACCOUNT ||--o{ PAYMENT : receives
    WORKSPACE ||--o{ CUSTOM_FIELD : defines
    WORKSPACE ||--o{ WORKFLOW_RULE : automates
    WORKSPACE ||--o{ AUDIT_LOG : records
    WORKSPACE ||--o{ SUBSCRIPTION : bills
```

Key tables (fields abbreviated):

- `workspaces(id, name, plan, locale_default, created_at)`
- `users(id, phone, email, password_hash, locale, numerals_pref)` — users global, membership per workspace.
- `user_memberships(user_id, tenant_id, role, invited_at, joined_at)`
- `contacts(id, tenant_id, name, primary_phone, email, company_id, owner_id, tags[], custom jsonb)` — **unique (tenant_id, primary_phone)** partial where not null.
- `deals(id, tenant_id, title, value, currency, pipeline_id, stage_id, status[open/won/lost], owner_id, expected_close_at, lost_reason, custom jsonb)`
- `stages(id, tenant_id, pipeline_id, name, position, probability)`
- `activities(id, tenant_id, type[task/call/note/meeting], subject, due_at, done_at, assignee_id, contact_id, deal_id)`
- `messages(id, tenant_id, channel_account_id, contact_id, direction, wa_message_id UNIQUE, body, template_name, status, sent_at)` — `wa_message_id` = webhook idempotency.
- `dues_accounts(id, tenant_id, contact_id, deal_id, total, currency, status)` + `payments(id, tenant_id, dues_account_id, amount, method, paid_at, receipt_file_id, entered_by)` — balance is computed, never stored (single source of truth).
- `custom_fields(id, tenant_id, entity, key, label, type, options jsonb)` — custom data lives in entity `custom` jsonb; one definition table.
- `audit_logs(id, tenant_id, actor_id, action, entity, entity_id, diff jsonb, ip, at)`
- `subscriptions(tenant_id, provider[bkash/nagad/stripe], external_id, status, period_end)`

**Indexing:** every tenant table leads with `tenant_id`; hot paths: `deals(tenant_id, pipeline_id, stage_id)`, `activities(tenant_id, assignee_id, due_at)`, `messages(tenant_id, contact_id, sent_at)`, `payments(tenant_id, dues_account_id)`.

**Money:** store as `NUMERIC(14,2)` + ISO currency code. Never floats.

## 5. API Design

- Base: `/api/v1`, JSON, cursor pagination (`?cursor=&limit=`).
- Auth: `Authorization: Bearer <jwt>`; refresh via httpOnly cookie on `/api/v1/auth/refresh`.
- Convention: workspace implied by token. Errors: `{code, message, detail?}` with stable machine codes (`ERR_DUPLICATE_PHONE`), HTTP status per verb.
- Resources: `contacts`, `companies`, `pipelines`, `stages`, `deals`, `activities`, `messages`, `dues-accounts`, `payments`, `workflows`, `reports/*`, `imports`, `webhook-endpoints`, `members`, `billing`.
- Bulk: `POST /imports` (multipart) → async job → progress at `GET /imports/{id}`; cap 10k rows (NFR-10).
- Webhooks out: `deal.stage_changed`, `deal.won`, `message.received`, `dues.payment_recorded` — HMAC-signed.
- OpenAPI schema auto-generated; TypeScript client generated into frontend repo in CI (single source of truth).

## 6. Background Jobs (Celery queues)

| Queue | Jobs | Trigger |
|---|---|---|
| `default` | imports, exports, PDF statements, report snapshots | API |
| `messaging` | WhatsApp sends, template dispatch, broadcast fan-out | API + schedules |
| `sync` | email sync loops, calendar sync | schedule |
| `reminders` | task reminders, due-date reminders | beat schedule, per-workspace timezone (Asia/Dhaka default) |

Retry: exponential backoff ×5; dead-letter table + alert. Every external call idempotent.

## 7. Security

- Passwords: argon2id. Sessions: 15-min access JWT + 30-day rotating refresh (reuse detection → revoke family).
- RBAC per SRS FR-901 enforced in service layer **and** RLS (§3); ownership checks in query, not in view decorators alone.
- Webhook inbound: Meta signature verify (x-hub-signature-256); payment callbacks: provider signature + amount re-verification against our own record.
- Uploads: MIME sniffing + size cap (10MB), stored in S3-compatible bucket with private ACL, served via short-lived signed URLs.
- Secrets: env-only, docker-secrets in prod; no secrets in DB.
- OWASP ASVS L1 checklist before each release; dependencies scanned (pip-audit, npm audit) in CI.
- Rate limiting: Redis token bucket per user and per IP (login: 5/min/IP with lockout backoff).

## 8. Frontend Architecture

```
app/
  (marketing)/        # SSR landing, pricing, blog — SEO for Bangla keywords
  (app)/              # authenticated CRM shell
    today/            # FR-402 rep screen (default landing for Members)
    pipeline/[id]/    # Kanban + list toggle
    contacts/  contacts/[id]/   # 360 timeline (FR-207)
    inbox/            # WhatsApp threads (FR-502/504)
    dues/             # khata view (FR-603)
    reports/
    settings/         # workspace, members, billing, workflows, i18n
  api/                # BFF-free: browser calls FastAPI directly
```

- **State:** TanStack Query for server state; Zustand only for UI-local (board drag state, theme). No global redux.
- **Design tokens** (CSS vars): `--surface, --ink, --brand (green 600 base, Bangla-friendly), --danger, --warn, radius 8/12, spacing 4-grid`. Light + dark themes from day 1 (BD low-light usage).
- **Typography:** Inter (Latin) + **Noto Sans Bengali** (bn) via `next/font`; numerals toggle swaps rendering layer (SRS §4.3).
- **Animation system (SRS §4.4):** one `motion` primitives file (`Fade`, `Press`, `Sheet`) wrapping Framer Motion with the three durations (150/250/300ms) — components import primitives only, never raw durations. `useReducedMotion` respected globally.
- **PWA:** manifest + service worker (Workbox): app-shell precache, GET mutation-offline queue for notes/tasks, WhatsApp send obviously requires network (queued with banner). Install prompt on Android.
- **Perf budget:** route JS ≤ 200KB gz for app pages; marketing pages LCP < 2s; Kanban uses virtualized board beyond 200 deals.

## 9. Integrations

| Integration | Model | Notes |
|---|---|---|
| WhatsApp Cloud API | per-workspace embedded signup (Meta Tech Provider flow) | Templates in Bangla submitted early (SRS §8.2); per-conversation pricing re-checked at build (BRS §11.5) |
| bKash Tokenized checkout | server-side grant + create/execute payment | Sandbox first; idempotent callback processing |
| Nagad merchant | same pattern as bKash behind one `PaymentProvider` interface | Abstract early — providers will churn |
| Stripe Billing | Checkout + webhooks; customer portal for self-serve | Global tier only |
| Google/Outlook | OAuth; token stored encrypted per user | S tier |

## 10. Environments, CI/CD, Ops

- **Envs:** `local` (docker compose: api, worker, pg, redis, minio, mailhog), `staging` (staging.bikri.app, seed data), `prod`.
- **CI (GitHub Actions):** lint (ruff, eslint) → typecheck (mypy, tsc) → tests (pytest, vitest, playwright e2e smoke) → build images → deploy staging on merge → prod on tag (manual gate).
- **Migrations:** alembic in deploy step; expand-contract pattern for zero-downtime.
- **Backups:** managed PG automated daily + WAL; monthly restore drill (NFR-08).
- **Observability:** Sentry (backend+frontend), structured JSON logs → Loki, uptime probe on `/healthz`, alerting to founder WhatsApp (fitting, isn't it).

## 11. Build Milestones (maps to BRS §10)

| M | Weeks | Scope | Definition of done |
|---|---|---|---|
| M0 | 1–3 | Repo, CI, auth (FR-101–106), tenancy + RLS, contacts CRUD + import (FR-201–206), design tokens + primitives | Founder runs own business on it |
| M1 | 4–10 | Pipeline/deals (FR-301–307), activities + Today (FR-401–404), dashboard (FR-801–802), onboarding wizard (FR-1001–1004), bn/en complete | 10 design partners active weekly |
| M2 | 11–16 | WhatsApp (FR-501–503), dues (FR-601–603), billing bKash/Nagad/Stripe (FR-902–904), audit log, PWA install | Public launch (BRS Phase 2) |
| M3 | Mo 5–7 | Workflows (FR-701), roles matrix depth, reports v2, email sync, perf pass | M2 retention ≥ 60% |
| M4 | Mo 8–12 | Public API + webhooks (FR-906), migration importers (FR-907), Stripe-portal polish, global i18n groundwork | 10 global paying customers |

## 12. Testing Strategy

- **Unit:** money math (balance calc), permission checks, custom-field validation, i18n completeness. Money/security logic gets table-driven tests (ponytail rule: non-trivial logic ships with a test).
- **API:** pytest + httpx against test PG (real RLS exercised — tenant-leak test per resource).
- **E2E (Playwright):** 6 golden paths: signup→import→deal→won→dues→statement; WhatsApp capture mock; permission 403 check; bn/en switch; offline queue note; export.
- **Load:** k6 on dashboard + import endpoints at M2 gate (SRS §8.3).
- **A11y:** axe-core in CI for app routes; manual screen-reader pass before launch.

## 13. Technical Risks

| Risk | Mitigation |
|---|---|
| WhatsApp embedded-signup approval friction | Start Meta business verification week 1; SMS/Messenger abstraction keeps product alive without it |
| RLS misconfig silently blocks queries | Tenant-leak e2e test in CI (§12); staging parities prod config |
| Import quality (real-world Excel chaos) | Mapping UI + row-level error report; never partial-silent (SRS §7) |
| bKash sandbox ≠ prod behavior | Contract tests + manual invoice fallback (FR-903) |
| Solo-founder ops load | Compose not k8s; managed PG; Sentry-first debugging; no page-99 optimization before data |

## 14. Limitations of This Design

1. **No detailed API contract or full DDL here** — this doc fixes decisions and shapes; endpoint-by-endpoint specs get generated from the FastAPI code + OpenAPI (single source of truth lives in code, not prose).
2. **Load numbers (§3, NFR-02) are projections** from comparable stacks, not benchmarks; re-baseline at M2 (§12).
3. **Offline PWA queue (§8) covers GET + notes/tasks only** — true offline-first CRM sync is out of scope and should stay out until users prove they need it.
4. **AI capture (FR-503) design is heuristic-first**; LLM provider choice and cost model are deliberately undecided — decide when M2 starts with real message volumes.
5. **Cost model not included** (infra + WhatsApp + SMS per user) — needed before pricing final sign-off; build it with BRS Phase 0 numbers.
6. **Security review is checklist-based (ASVS L1)**, not a penetration test — budget an external pentest before M4/global.
7. **RLS + connection pooling is unpinned.** §3 sets `app.tenant_id` "per connection/transaction" but names no pooling mode. Under transaction pooling (pgbouncer), a session-level `SET` persists on the shared server connection and can leak one tenant's context into another tenant's transaction — it must be `SET LOCAL` inside the transaction, and the pooling mode must be fixed in deploy config, not left to implementer choice.
8. **Google restricted-scope verification is an untracked M3 blocker.** Gmail API uses restricted scopes, which require Google OAuth app verification plus a third-party security assessment (CASA) with multi-week lead time. Meta template approval is tracked (§13); Google's equivalent appears on no milestone list. Start it before M3, not during it.
9. **NFR-03 (99.5% availability) has no matching operations reality.** One VPS + managed PG + solo founder means no HA and no on-call rota; 99.5% (~3.6h/month) is a target, not a commitment. Do not put an uptime SLA in marketing or pricing until M3+, and define RTO explicitly (WAL/PITR gives minute-level RPO; time-to-restore is unmeasured).
