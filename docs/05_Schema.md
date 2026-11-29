# 05 — Database Schema (PostgreSQL 16)

Complete relational schema. SQLAlchemy models mirror this exactly; Alembic migrations are generated from them. Phase tag = when the table ships (06_Plan).

---

## 1. Conventions (locked)

- PKs: `uuid` via `gen_random_uuid()`. Timestamps: `timestamptz`, `created_at`/`updated_at` on every table (app-managed `onupdate`).
- Every tenant table leads with `tenant_id uuid` → FK `workspaces(id)`.
- **Enums = `VARCHAR` + `CHECK` constraints** (not native PG enums — migrations stay cheap).
- **Money:** `NUMERIC(14,2)` + workspace-level currency. **v1 = one currency per workspace** (`workspaces.currency`, default `BDT`) — deals/dues carry no own currency (locked resolution of SRS §8.8; M4 re-opens multi-currency).
- Money arithmetic in `Decimal`/SQL only; **balance is always derived** (`total − Σ payments`), never stored.
- Soft delete (`deleted_at timestamptz null`) only on: `contacts`, `companies`, `deals`, `dues_accounts`, `activities`. Everything else hard-deletes with audit.
- Extensions: `citext` (emails), `pgcrypto` (digest); `gen_random_uuid()` is built-in on PG16.

## 2. Tables

### Phase 1 — Tenancy & Auth

**users**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| phone | varchar(20) | UNIQUE, nullable |
| email | citext | UNIQUE, nullable |
| password_hash | text | nullable (OTP-only users have none) |
| phone_verified | boolean | default false |
| locale | varchar(2) | default 'bn', CHECK in ('bn','en') |
| numerals_pref | varchar(7) | default 'latin', CHECK in ('latin','bengali') |
| is_staff | boolean | default false |
| deleted_at / created_at / updated_at | | |

CHECK: `phone IS NOT NULL OR email IS NOT NULL`.

**otp_codes** — hashed codes only, never plaintext
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| purpose | varchar(10) | CHECK in ('signup','login','reset') |
| target | varchar(20) | phone or email |
| code_hash | text | |
| expires_at | timestamptz | created_at + 5 min |
| attempts | int | default 0; verify fails at >5 |
| consumed_at / created_at | | |

Index `(target, purpose, created_at desc)`. Resend cooldown 60s enforced in service (Redis).

**refresh_tokens** — rotation with reuse detection
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| user_id | uuid | FK users |
| family_id | uuid | all rotations of one login share it |
| token_hash | text | UNIQUE |
| device / ip | text / inet | |
| expires_at | timestamptz | 30 days |
| revoked_at / replaced_by | / uuid | reuse of revoked → revoke whole family |

Index `(user_id, expires_at)`.

**workspaces**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK (= tenant_id everywhere) |
| name | varchar(120) | |
| plan | varchar(10) | CHECK in ('free','starter','pro','business') |
| currency | char(3) | default 'BDT' (v1: never changes after creation) |
| locale_default | varchar(2) | default 'bn' |
| timezone | text | default 'Asia/Dhaka' |
| trial_ends_at | timestamptz | nullable (FR-904: +14d on signup) |
| owner_onboarded | boolean | default false (gates /onboarding) |
| created_at / updated_at | | |

**user_memberships**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| tenant_id | uuid | FK workspaces |
| user_id | uuid | FK users |
| role | varchar(10) | CHECK in ('owner','admin','member','viewer') |
| invited_by / invited_at / joined_at / deactivated_at | | |

UNIQUE `(tenant_id, user_id)`. One row per workspace has `role='owner'` (service-enforced + trigger check).

### Phase 2 — CRM Core

**companies**: id, tenant_id, name varchar(200), domain, address, custom jsonb, created_by → users, created_at, updated_at, deleted_at. Index `(tenant_id, name)`.

**contacts**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| tenant_id | uuid | FK |
| name | varchar(200) | |
| primary_phone | varchar(20) | nullable (lead captures may lack it) |
| secondary_phone / email / address | | |
| company_id | uuid | FK companies, nullable |
| owner_id | uuid | FK users, nullable |
| tags | text[] | default '{}' |
| custom | jsonb | default '{}' (validated against custom_fields) |
| created_by / created_at / updated_at / deleted_at | | |

UNIQUE partial `(tenant_id, primary_phone) WHERE deleted_at IS NULL AND primary_phone IS NOT NULL` (dedupe, FR-203). Indexes: `(tenant_id, owner_id)`, GIN `(tags)`.

**custom_fields**: id, tenant_id, entity CHECK in ('contact','company','deal'), key varchar(40), label, type CHECK in ('text','number','date','select','multiselect'), options jsonb, required bool, position int. UNIQUE `(tenant_id, entity, key)`.

**pipelines**: id, tenant_id, name, position int, created_at, archived_at null. FK cross-ref on default pipeline per workspace (service).

**stages**: id, tenant_id, pipeline_id FK, name, position int CHECK 1..15, probability int CHECK 0..100 (used by FR-308 weights). Index `(pipeline_id, position)`; reorder runs in one transaction (uniqueness by app, position gaps allowed).

**deals**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| tenant_id | uuid | FK |
| title | varchar(200) | |
| value | numeric(14,2) | default 0, CHECK ≥ 0 |
| pipeline_id / stage_id | uuid | FKs; stage belongs to deal's pipeline (trigger-checked) |
| status | varchar(6) | CHECK in ('open','won','lost') |
| owner_id | uuid | FK users |
| contact_id | uuid | FK contacts, nullable v1 (single primary contact) |
| source | varchar(40) | null |
| expected_close_at | date | null |
| closed_at | timestamptz | set on won/lost |
| lost_reason | varchar(40) | required when status='lost' (CHECK) |
| custom / created_by / created_at / updated_at / deleted_at | | |

Indexes: `(tenant_id, pipeline_id, stage_id) WHERE status='open'`, `(tenant_id, owner_id, status)`, `(tenant_id, expected_close_at)`.

**activities**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| tenant_id | uuid | FK |
| type | varchar(8) | CHECK in ('task','call','note','meeting') |
| subject | varchar(200) | |
| body | text | null |
| status | varchar(5) | CHECK in ('open','done'), tasks only |
| due_at | timestamptz | tasks only |
| done_at | timestamptz | |
| duration_sec | int | calls |
| outcome | varchar(40) | calls (FR-404) |
| assignee_id | uuid | FK users |
| contact_id / deal_id | uuid | FKs; **CHECK contact_id OR deal_id NOT NULL** |
| created_by / created_at / updated_at / deleted_at | | |

Index (Today, FR-402): `(tenant_id, assignee_id, status, due_at) WHERE type='task' AND status='open'`. Also `(tenant_id, contact_id)`, `(tenant_id, deal_id)`.

**files**: id, tenant_id, uploader_id, kind CHECK in ('receipt','attachment','import'), mime, size_bytes bigint CHECK ≤ 10_485_760, storage_key text, created_at.

**import_jobs**: id, tenant_id, created_by, entity CHECK in ('contact'), status CHECK in ('pending','mapping','running','done','failed'), total_rows, imported_rows, skipped_rows, failed_rows ints, mapping jsonb, error_report_file_id → files, created_at, finished_at.
**import_row_errors**: id, tenant_id, import_job_id FK, row_number int, column_name, error_code varchar(40), raw_value text. Index `(import_job_id, row_number)`.

### Phase 2 — Messaging (M2)

**channel_accounts**: id, tenant_id, provider CHECK in ('whatsapp','messenger','sms'), external_id (WABA/phone id), display_name, credentials_encrypted bytea (per-tenant envelope, AES-GCM), status CHECK in ('connected','disconnected','suspended'), connected_by → users, created_at, updated_at.

**messages**
| Column | Type | Constraints |
|---|---|---|
| id | uuid | PK |
| tenant_id / channel_account_id / contact_id | uuid | FKs |
| direction | varchar(3) | CHECK in ('in','out') |
| wa_message_id | varchar(80) | **UNIQUE where not null** — webhook idempotency |
| template_name | varchar(80) | null for free-form |
| body | text | |
| media_file_id | uuid | FK files null |
| status | varchar(10) | CHECK in ('received','queued','sent','delivered','read','failed') |
| error_code / sent_at / created_at | | |

Index `(tenant_id, contact_id, sent_at desc)` (thread view, FR-502).

### Phase 2 — Dues/Khata (M2)

**dues_accounts**: id, tenant_id, contact_id FK, deal_id FK null, title, total numeric(14,2) CHECK > 0, status CHECK in ('open','settled','written_off'), due_date date null (overdue engine), created_by, created_at, updated_at, deleted_at. Index `(tenant_id, status, due_date)`.

**payments**: id, tenant_id, dues_account_id FK, amount numeric(14,2) CHECK > 0, method CHECK in ('cash','bkash','nagad','bank','other'), paid_at date, receipt_file_id → files null, note, entered_by → users, created_at. Index `(tenant_id, dues_account_id)`.
**Overpayment guard (locked):** trigger `payments_no_overpay` — inside the insert transaction, if `Σ payments + NEW.amount > dues.total` → raise. Race-safe money rule (FR-602, SRS §7).

### Phase 2 — Audit & Billing (M2)

**audit_logs** (insert-only; no UPDATE/DELETE grants): id, tenant_id, actor_id → users null, actor_type CHECK in ('user','staff','system'), action varchar(60) (`auth.login`, `contact.delete`, `export.run`, `impersonation.start` …), entity varchar(40), entity_id uuid null, diff jsonb null, ip inet, created_at. Index `(tenant_id, created_at desc)`.

**subscriptions**: id, tenant_id, plan, provider CHECK in ('bkash','nagad','stripe','manual'), status CHECK in ('trialing','active','past_due','canceled'), period_start, period_end, external_id, created_at, updated_at. Index `(tenant_id)`.
**invoices**: id, tenant_id, subscription_id FK null, amount numeric(14,2), provider, external_id, status CHECK in ('pending','paid','failed','refunded'), paid_at, created_at.

### M3 / M4

**workflow_rules** (M3): id, tenant_id, name, trigger CHECK in ('deal.stage_changed','task.overdue','capture.created'), conditions jsonb, actions jsonb (≤5, schema-validated), enabled bool, created_by, created_at.
**webhook_endpoints** (M4): id, tenant_id, url, secret, events text[], active bool, created_by, created_at.

## 3. Row-Level Security & Auth Flow

### RLS contract (TECH §14.7 locked)
```sql
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contacts FORCE ROW LEVEL SECURITY;   -- even table owner obeys
CREATE POLICY tenant_isolation ON contacts
  USING (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);
```
- Applied to **every tenant table** (single migration helper function `add_tenant_policy(table)`).
- App runtime role ≠ migration role. Migration role has `bypassrls`; app role does not.
- **Every transaction: `SET LOCAL app.tenant_id = '<uuid from JWT>'`** — session-level `SET` is forbidden. **Pooling = transaction mode** (pgbouncer), pinned in deploy config.
- Celery workers follow the same rule per task transaction (tenant resolved from the job payload).
- **CI gate:** tenant-leak test per resource — (a) app role with no `app.tenant_id` → 0 rows; (b) tenant A's JWT requesting tenant B's row id → 404/403, never data.

### Auth flow (FR-101–106)
1. `POST /auth/otp/request {phone|email, purpose}` → hash & store code (6 digits, 5-min TTL), 60s resend cooldown (Redis), 5-attempt cap.
2. `POST /auth/otp/verify {target, code, purpose, workspace_name?}` → signup: create user (+workspace, trial) or login; issues access JWT (15 min; claims `sub`,`tid`,`role`) + refresh (30 d, family).
3. `POST /auth/refresh` (httpOnly cookie) → rotation; reuse of a revoked token → revoke family (audit-logged).
4. `POST /auth/switch-workspace {workspace_id}` → re-issues JWT with new `tid` (multi-workspace users).
5. `POST /auth/logout-all` → revoke all families. Email/password login (optional second factor path) uses the same session machinery.
6. Staff impersonation (FR-909): staff JWT type `imp` wrapping target `tid`; every request writes audit + UI shows banner.

### Contact 360 timeline (FR-207)
Service-level UNION (no materialized view): `activities ∪ messages ∪ payments ∪ deals` for contact, ordered by event time, paginated by cursor. Indexes above cover each branch.

## 4. Schema Limitations

1. `tags text[]` (not a normalized tag table) — fine at our scale; migrating to a tag table is a known, cheap refactor if filtering needs grow.
2. v1 deals have **one** `contact_id` (multi-party deals deferred); pipeline/stage reorder uniqueness is transaction-enforced, not constraint-enforced (position-gap design).
3. Single-currency is a schema-level lock (`workspaces.currency`); M4 multi-currency needs a migration plan written **before** the global slice, not during it (SRS §8.8).
4. `messages.body` stores content plainly (needed for search/thread UX); sensitive-field-level encryption is limited to `channel_accounts.credentials_encrypted` for v1 — revisit if compliance demands more.
