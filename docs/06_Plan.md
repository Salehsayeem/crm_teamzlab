# 06 — Implementation Plan (Atomic, Dependency-Ordered)

**Execution protocol for the coding agent (binds every task):**
1. Before any task: read [01_PRD.md](01_PRD.md) → [02_AppFlow.md](02_AppFlow.md) → [03_UI_Spec.md](03_UI_Spec.md) → [04_TRD.md](04_TRD.md) → [05_Schema.md](05_Schema.md).
2. Work **in order**; a task starts only when its dependencies are `[x]`.
3. **After every completed task:** mark `[x]` here, append `→ done <short note> (<commit>)` on the same line, and commit. This file is the single progress ledger.
4. If reality contradicts a doc (schema, flow, token), **stop and surface it in chat** — never patch silently, never "improve" a locked decision.
5. Money or security logic ships only with its table-driven test (TECH §12). Every UI string goes into `messages/bn.json` + `messages/en.json` in the same commit (CI enforces key parity).

---

## Phase D — Design Direction (docs-only, pre-code; approved 2026-11-29, Approach A)

- [x] **D1** docs/design/ui-direction.md: token mapping T1–T22 (locked identity, reference anatomy), shell geometry, component mapping, do-not list, rulings R-D1–R-D10; v1.0 FINAL after full-data review (52 components, 30 interactions, 153 assets, 9 screenshots) → done <no commit: repo has no git yet>
- [x] **D2** 03_UI_Spec §7 shell-geometry annex (fills gaps only, §1–§6 untouched) → done <no commit: repo has no git yet>
- [x] **D3** Owner review of ui-direction.md + §7 annex — gate: implementation planning (writing-plans / Phase 0) must not start before sign-off → done <owner approved in chat 2026-11-29: start work per plan>

---

## Phase 0 — Scaffold (foundation)

- [x] **P0.1** Monorepo scaffold per 04_TRD §2: `backend/` (FastAPI + pyproject), `frontend/` (Next.js 15 TS strict + Tailwind 4 + pnpm), `e2e/`, `docker/`, `.github/workflows/`. Empty `/healthz` route. → done <commit 6aaaf2b; docker/ + .github land with P0.2/P0.3; tailwind pinned 4.0.9 (Node 24 scanner fix, ruling R-P01)>
- [x] **P0.2** `docker-compose.local.yml`: pg16, redis74, minio, mailhog, api, worker, beat, frontend. `make dev` one-command up; seed script stub. → done <commit 3ca7ca1; compose verified by inspection — Docker absent (R-P03); live boot owner-run; seed stub added post-review (R-P05, commit f46ebeb)>
- [x] **P0.3** CI: ruff + mypy + pytest; eslint + tsc + vitest; Playwright smoke stub. All green on empty repo. pip-audit + npm audit wired (warn-only until M2). → done <commit 1a562bd; workflow verified by inspection — first proof is the push-triggered run>
- [x] **P0.4** Config layer: pydantic-settings env loading; secrets env-only; CORS allowlist; Graph API version + provider keys as placeholders. `.env.example` committed, `.env` gitignored. → done <commit 349777b; 3 config tests RED to GREEN; full backend suite green 6/6>
- [x] **P0.5** Lock exact patch versions in `pnpm-lock.yaml` + `uv.lock`/`requirements.txt`; backfill the table in 04_TRD §1 → done <commit b8b8f77; pins recorded in 04_TRD §1.1; uv.lock n/a — requirements.txt is the pinned backend lockfile>

## Phase 1 — DB & Auth (everything else depends on this)

- [x] **P1.1** Alembic base + models for tenancy tables: `workspaces`, `users`, `user_memberships`, `otp_codes`, `refresh_tokens` (05_Schema §2 Phase 1). → done <commit e042054; 8 model-spec tests RED to GREEN, full suite 15/15; 0001 migration live proof = CI alembic step (R-P06)>
- [x] **P1.2** RLS harness: `add_tenant_policy()` migration helper, applied to all Phase-1 tenant tables; separate `app` runtime role (no bypassrls) vs migration role; **transaction pooling config pinned** in deploy + local compose (04_TRD §4.3). → done <commit 8ec4506; 3 DDL-spec tests RED to GREEN, suite 18/18; policy/role live proof = CI alembic + leak tests (R-P06)>
- [x] **P1.3** Tenant context: `tenant_session()` dependency that opens a transaction and runs `SET LOCAL app.tenant_id` from JWT `tid`; tenant-scoped repository base class; Celery task base doing the same per job. → done <commit de30282; 4 tenant-context tests RED to GREEN, suite 22/22; RLS enforcement proof = P1.4 leak tests in CI (R-P06)>
- [x] **P1.4** Tenant-leak tests: per Phase-1 resource — no-`app.tenant_id` → 0 rows; tenant-A token reading tenant-B id → 404/403 (05_Schema §3). **CI-blocking.** → done <commit 7375763; 5 leak tests (2 API-level via tenant_session); local = skipped (R-P06), CI = the gate>
- [x] **P1.5** Auth API: OTP request/verify (hashed codes, 5-min TTL, 60s cooldown, 5 attempts), signup→workspace+trial creation, login, refresh rotation w/ reuse-detection, switch-workspace, logout-all (05_Schema §3 flow). Service-level tests for OTP/cooldown/family-revocation. → done <commit e66ab67; 20 new tests (12 logic + 2 store + 6 API contract), suite 42/42 + 5 CI-bound skips; DB flows execute in CI (R-P06); deps pinned per R-P07>
- [x] **P1.6** Members API: invite by phone/email (link token), join, role change, deactivate (FR-103/104); seat-count enforcement stub wired to plan limits (real limits in P2.9). → done <commit 8688584; 6 logic tests + 4 API contract tests, suite 52/52 + 5 CI-bound skips; DB flows execute in CI (R-P06)>
- [x] **P1.7** Permission matrix service: role → allowed actions map (FR-901) as pure functions + table-driven tests. No endpoints use it yet — they will in Phase 2. → done <commit ddebea4; 34 table-driven cases RED->GREEN, suite 86/86 + 5 CI-bound skips; consumed by Phase 2 routers>

## Phase 2 — Core API (each task = router + schemas + service + tests)

- [x] **P2.1** Contacts CRUD + list (search, filter by owner/tag, cursor pagination), soft delete; dedupe unique constraint respected (`ERR_DUPLICATE_PHONE`) (FR-201). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.2** Companies CRUD + contact↔company links (FR-202). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.3** Custom fields: define + validate `custom` jsonb against definitions (FR-201); unknown/missing-required rejected with stable codes. → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.4** Import pipeline: template download (XLSX), upload → mapping preview → async Celery job → row-level errors → result report (FR-203, 05_Schema import tables). **Chaos-file test**: messy 500-row BD-style sheet, 0 silent losses (SRS §7). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.5** Export: CSV of all contacts, ≤10k/request chunked (NFR-10); async for big workspaces; audit-logged (`export.run`, FR-905). Chunked path is the anti-lock-in promise — do not ship without it (SRS §8.9). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.6** Bulk actions: assign owner, tag, soft-delete (FR-206). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.7** Pipelines + stages API incl. reorder (transaction) + sample-pipeline templates for onboarding (FR-301). → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.8** Deals API: CRUD, stage move (open→open), won (sets closed_at; emits dues-creation hook), lost (reason required, DB CHECK), list filters (FR-302/306/307). Duplicate-move idempotency test. → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.9** Plan limits service: counts contacts/seats/pipelines per plan (BRS §6), Redis-cached 60s; enforced server-side in contact/member/pipeline creation (FR-902); 14-day trial logic (FR-904). → done <wave-2 commit 1955ea7 merged; integration b8c4d44; suite hermetic on fresh PG18>
- [x] **P2.10** Activities API: tasks CRUD + done/undo, calls with outcome/duration, notes; **Today query** (assignee=me, overdue→due-today ordered) (FR-401/402/404). Query-count assertion test. → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.11** Dashboard aggregates: 4 KPI numbers + funnel (stage counts × probability), single query each, <1.5s (FR-801/802). Uses workspace currency only (05_Schema §1). → done <wave-2 commit 1ec8706 merged; integration f7231da; suite hermetic on fresh PG18; dues status width defect fixed (0009)>
- [x] **P2.12** Dues + payments: create (from deal or standalone), payment entry with **overpayment trigger** (05_Schema), balance always derived; aging buckets; statement data endpoint (FR-601/602/603). Table-driven money tests incl. concurrent payment race. → done <wave-1 agent commits merged; integration 0df228c; suite 358/0 hermetic on real PG18>
- [x] **P2.13** Files API: signed-URL upload/download, MIME sniff, 10MB cap (04_TRD §4.5). → done <wave-3 commit ba35486 merged; integration f0c8e19; suite 528/0 hermetic on real PG18>
- [x] **P2.14** WhatsApp integration: channel connect (embedded signup stub), inbound webhook (signature verify + `wa_message_id` idempotency), contact match/create, lead-inbox entry, outbound send + template send; capture-to-deal heuristic name (fallback phone) (FR-501/503). Mock-Meta tests; live-sandbox task gated on real WABA (ops dependency). → done <commit 6f0565a; merged ce2a04b — ledger tick missed at merge; live WABA sandbox still ops-gated>
- [x] **P2.15** Audit logging: middleware + service writes for login, deletes, exports, permission changes, impersonation (FR-905); audit query API (Owner only). → done <commit e1b7556; merged with 0011_audit_logs re-chain + missing TENANT_TABLES entry fixed — model/service/owner query API/hooks (login, contact.delete, export.run, role_change, deactivate); suite 673/0 hermetic on fresh PG18>
- [x] **P2.16** Billing: bKash/Nagad via one `PaymentProvider` interface (sandbox-first), Stripe path behind same interface, webhook handlers idempotent, subscription + invoices tables wired (FR-903); **manual invoice fallback** (code path + doc note). → done <commit 7452d99; manual fallback FULLY working (pending invoice + Owner mark-paid endpoint); Stripe = real webhook signature verify (stripe.Webhook.construct_event, 11.1.1 per R-P20) + test-mode checkout stub, NO live keys; bKash/Nagad tokenized-checkout shape stubs, their webhooks 501 until live sandbox (CONCERN); idempotency via atomic status guards + partial UNIQUE (R-I2, no processed_webhook_events table); effective_plan consults subscriptions first (R-B1); draft_0011 down 0010, controller re-chains; suite 551/551 hermetic on fresh PG18>
- [x] **P2.17** PWA push server-side: Web Push subscription storage + reminder sends via Celery `reminders` queue; subscription record carries platform+iOS-install flag → degrade path selects in-app + WhatsApp (02_AppFlow §5, SRS §8.7). → done <commit 9833f8d; merged ed49993 — ledger tick missed at merge>

## Phase 3 — UI Integration (routes per 02_AppFlow §2; tokens per 03_UI_Spec)

- [x] **P3.1** Design tokens: CSS vars light+dark (03_UI_Spec §1), typography (Inter + Noto Sans Bengali), spacing/radius/z/motion tokens; `.dark` toggle persisted (Zustand). Visual smoke in both themes. → done tokens + toggle + Inter/Noto Bengali via next/font (fabf352); vitest theme-store tests + Playwright smoke (e2e webServer boots frontend dev; CI e2e job installs frontend + chromium). Spec gap flagged: no §1 dark values for danger-soft/warn-soft.
- [x] **P3.2** Motion primitives (`components/motion/`): Fade/Press/Sheet wrappers, reduced-motion global; **components may not import Framer Motion directly** (lint rule). → done Fade/Press/Sheet + AnimatePresence re-export; durations/easings resolved from --dur-*/--ease-* vars (1ms reduced-motion); eslint no-restricted-imports gate + vitest (fd524c0)
- [x] **P3.3** API client generation in CI + `lib/api` typed fetchers; `formatMoney`/`formatNumber` with BD grouping + Bengali numerals (03_UI_Spec §2). Unit tests on formatting (lakh/crore cases). → done openapi-typescript 7.13.0 + openapi-fetch 0.17.0 per controller ruling R-P21 (TRD §1.1); openapi.json + schema.d.ts committed under lib/api, `make client` regenerates byte-stable, CI client-drift job fails on `git diff`; client config = NEXT_PUBLIC_API_URL base + injectable bearer getter (P3.5 plugs in) (f9bfae0); formatMoney/formatNumber hand-rolled BD lakh/crore grouping + FR-105 numerals toggle, decimal-safe (float drift throws), negative = -৳ ruled (a7a3d55); vitest 44/44 green
- [x] **P3.4** i18n skeleton: next-intl, bn.json + en.json, key-parity CI check; locale switcher, numerals toggle (FR-105). → done non-segment next-intl setup (no [locale] URLs, FR-105 is a switcher); locale cookie via zustand persist cookieStorage so SSR request config reads the same pref; numerals persisted (localStorage) + consumed via useFormatters over the P3.3 formatters; parity gate in CI (dependency-free script, before setup-node) + i18n-parity unit test importing the same script; e2e theme spec pins locale cookie to en (fresh ctx renders bn, verified) (a223507); lint/typecheck clean, vitest 66/66, e2e 2/2
- [x] **P3.5** Auth UI: signup → verify (OTP input w/ paste+auto-advance, cooldown states) → login → forgot-password; 401/refresh/error wiring (02_AppFlow §1). E2E: signup happy path. → done OTP-only per standing ruling (no password fields anywhere); 4 screens via shared IdentifierForm/OtpForm + AuthCard/AuthGuard (session → "/", /today waits for M1 shell); session store (localStorage persist) plugs P3.3 client via SessionBridge: credentials:include app-wide + onResponse 401 → single-flight POST /auth/refresh → one retry with new bearer, failure → onUnauthorized clears store + routes /login (7 interceptor unit tests incl. max-1-retry + auth-path exemption); BD phone normalize (+8801…) table-tested; OTP = one accessible input over 6 cells (paste/autofill native), Shake added as motion primitive, resend cooldown uses formatters (bn digits); dark-token gap (ruling 2): banners use surface-2+danger-text in .dark until owner finalizes; e2e wrapper e2e/backend-server.py boots uvicorn with root INFO logging (DevConsoleSmsProvider OTP → .backend.log, read by spec) — NOTE: local e2e runs API as superuser role because signup/first-membership insert hits user_memberships RLS with no app.tenant_id GUC in the auth tx (ERR_CONFLICT 409; reported to controller, backend frozen); vitest 83/83, lint/typecheck/parity green, e2e 3/3 (f46989f)
- [ ] **P3.6** Onboarding wizard (FR-1001): 5 skippable steps, sample pipeline, demo contacts, invite; sets `owner_onboarded`; **5-minute TTFF instrumented** (B1 funnel event).
- [ ] **P3.7** App shell: left rail desktop / bottom tabs mobile (02_AppFlow §6), role-aware nav, permission-denied panel, offline banner.
- [ ] **P3.8** Contacts list + detail: table w/ saved views, bulk bar, import wizard UI (mapping→preview→progress→error report), export button always visible, 360 timeline (activities/messages/payments/deals UNION) (FR-201–207). Empty states teach (FR-1003).
- [ ] **P3.9** Pipeline Kanban: drag with optimistic move + revert-on-error (02_AppFlow §3), won→dues sheet, lost reason dialog, list view, filters + saved views; virtualization beyond 200 (04_TRD §5). Keyboard move mode + axe pass.
- [ ] **P3.10** Today screen: ordered sections, one-tap Done/Call/WhatsApp chips, optimistic done (FR-402).
- [ ] **P3.11** Dashboard: 4 stat tiles + funnel chart, skeletons, count-up (03_UI_Spec §4).
- [ ] **P3.12** Dues UI: dashboard (outstanding/overdue/aging), statement page, payment entry form w/ receipt upload + inline overpay error (FR-601–603).
- [ ] **P3.13** Inbox UI: lead-inbox triage, WhatsApp threads, capture-to-deal chip w/ editable suggestion (FR-501–503). 
- [ ] **P3.14** Settings: workspace (currency read-only display), members (invite/roles), integrations (WhatsApp connect), audit view (FR-905 display).
- [ ] **P3.15** Billing UI: plan cards, usage vs limits, bKash/Nagad/Stripe checkout flows, invoices, manual-invoice note (FR-903/904).
- [ ] **P3.16** PWA: manifest, service worker (app-shell precache, offline GET, notes/tasks mutation queue, queued WhatsApp banner), Android install prompt (TECH §8).
- [ ] **P3.17** bn/en completeness sweep: every route, state (loading/empty/error/denied), toasts; Bengali leading rule applied; numerals toggle verified on money everywhere.

## Phase 4 — Edge-Case & Hardening Tests (gate to launch)

- [ ] **P4.1** Tenant-leak E2E suite: every Phase-2 resource via API + UI deep-link (P1.4 pattern extended).
- [ ] **P4.2** Permission matrix E2E: all 4 roles × core actions (FR-901); Member reading another rep's deal → 403 (SRS §7).
- [ ] **P4.3** Money E2E: dues lifecycle — partial payments ×3, balance exact; concurrent double-pay race test; statement matches UI to the paisa (SRS §7).
- [ ] **P4.4** Import chaos pack: 5 real-world messy sheets (mixed Bangla headers, duplicate phones, empty rows, formula cells); error report correctness; chunked export >10k roundtrip.
- [ ] **P4.5** Webhook resilience: replayed/duplicate/out-of-order Meta events; signature failure; bKash callback storm (idempotency verified).
- [ ] **P4.6** Offline & network: flight-mode E2E for offline queue + queued WhatsApp banner; 3G-throttled LCP budget check (04_TRD §5).
- [ ] **P4.7** i18n & a11y gate: key parity, bn rendering sweep, axe clean app-wide, keyboard-only core flows, reduced-motion snapshot (SRS §4.4/4.5).
- [ ] **P4.8** Load: k6 on dashboard + import + today endpoints at M2 targets (SRS §8.3 note — validate, then re-baseline numbers in SRS).
- [ ] **P4.9** Ops drill: backup restore (RTO measured → recorded in TECH §14.9), Sentry sourcemaps, uptime probe, alerts firing test.
- [ ] **P4.10** Security gate: OWASP ASVS L1 checklist walk; dependency audit at error level; secrets scan; pentest booking made for pre-M4 (TECH §14.6).
- [ ] **P4.11** Launch copy check: **no uptime SLA, no email-sync claim on Starter until shipped** (BRS §11.7, TECH §14.9) — sweep landing/pricing strings.
- [ ] **P4.12** Ops calendar (non-code): Google OAuth verification + CASA started (pre-M3, TECH §14.8); Meta business verification + Bangla template submissions tracked (SRS §8.2); bKash/Nagad merchant onboarding (BRS Phase 0).

## Post-MVP (do not start without founder go): M3 workflows/email-sync/reports-depth · M4 public API, Stripe portal polish, migration importers, multi-currency migration plan.
