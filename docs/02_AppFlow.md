# 02 — App Flow & State Machine

Screen-by-screen routes, guards, actions, and the states every screen must handle (loading / empty / error / permission-denied). Milestone column = when to build it (TECH §11).

---

## 1. Global Auth/Setup State Machine

```
[Visitor] ──signup──> [OTP Verify] ──ok──> [Workspace: create | join-via-invite]
     │                                              │
     └──login──> [Session valid?] ─no──> [OTP/Password]  │
                        │yes                             │
                        ▼                                ▼
                 [Onboarding wizard] ──done/skip──> [App Shell]
                        ▲                                │
                        └── only first time (owner_onboarded flag)
```

- Unauthenticated hit on any `/app/*` route → redirect `/login` with `?next=` preserved.
- 401 after refresh-token failure → logout → `/login` (never a silent loop; max 1 refresh retry).
- Valid session hitting `/login|/signup` → redirect to default landing (`/today`, or `/` for marketing state).

## 2. Route Table

### Marketing (SSR, no auth)
| Route | Screen | Pri |
|---|---|---|
| `/` | Landing: hero, Bangla value props, WhatsApp CTA, waitlist | M2 |
| `/pricing` | Tier table (BRS §6), bn/en | M2 |

### Auth (no auth required)
| Route | Screen | States | Pri |
|---|---|---|---|
| `/signup` | Phone (+BD country locked v1) or email → request OTP | sending / cooldown-60s resend / too-many-attempts | M0 |
| `/verify` | 6-digit OTP input (auto-advance, paste support) | wrong-code ×5 lockout / expired / resend | M0 |
| `/login` | Phone/email + OTP | unverified-number path → `/verify` | M0 |
| `/forgot-password` | Phone OTP re-issue + verify flow (OTP-only auth; no passwords) | sent / invalid-token | M0 |

### Onboarding (auth; Owner only; once)
| Route | Screen | Pri |
|---|---|---|
| `/onboarding` | Wizard steps: 1 language → 2 business type → 3 sample pipeline auto-created → 4 import contacts (or 5 demo contacts) → 5 invite teammate — every step skippable except language (FR-1001) | M1 |

### App shell (`/app/*` — implies auth; nav: Today, Pipeline, Contacts, Inbox, Dues, Reports, Settings)
| Route | Screen | Roles | Milestone |
|---|---|---|---|
| `/app/today` | **Default landing for Members.** Overdue → due-today → follow-ups; one-tap Done/Call/WhatsApp (FR-402) | all | M1 |
| `/app/pipeline` | Pipeline picker + board | all | M1 |
| `/app/pipeline/[id]` | Kanban (drag) ↔ list toggle; filters + saved views | all | M1 |
| `/app/contacts` | Table: search, filters, bulk bar on select; Import & Export buttons always visible (FR-204) | all | M0 |
| `/app/contacts/[id]` | Contact 360 timeline (FR-207): deals, tasks, calls, messages, payments | all | M0 core → M1 full timeline |
| `/app/inbox` | Lead-inbox triage (FR-305) + WhatsApp threads (FR-502) | all | M2 |
| `/app/dues` | Dues dashboard (FR-603) | Owner/Admin/Viewer | M2 |
| `/app/dues/[id]` | Statement + payment entries (FR-601/602) | Owner/Admin | M2 |
| `/app/reports` | Funnel (FR-802); rep performance permission-gated (FR-803) | Owner/Admin | M1 funnel → M3 depth |
| `/app/settings/workspace` | Name, currency (read-only v1 = BDT), locale default | Owner/Admin | M0 |
| `/app/settings/members` | Invites, roles, deactivate | Owner/Admin | M0 |
| `/app/settings/billing` | Plan, usage vs limits, invoices, pay via bKash/Nagad/card | Owner | M2 |
| `/app/settings/integrations` | WhatsApp connect (Meta embedded signup), email (M3), calendar (M3) | Owner/Admin | M2 |
| `/app/settings/workflows` | Rule builder (≤3 triggers × 5 actions, FR-701) | Owner/Admin | M3 |
| `/app/settings/audit` | Audit log (FR-905) | Owner | M2 |

### System
| Route | Purpose | Pri |
|---|---|---|
| `/api/v1/*` | FastAPI (04_TRD §5) | M0 |
| `/healthz` | uptime probe (no auth, no DB) | M0 |
| `/.well-known/*`, `manifest.json`, `sw.js` | PWA install | M2 |

## 3. Per-Screen Action Contracts (examples that set the pattern)

**Kanban drag** (`/app/pipeline/[id]`):
1. Drag card → ghost at 0.95 opacity; drop target stage highlights.
2. Drop → optimistic move (TanStack Query cache patch) → `PATCH /api/v1/deals/{id} {stage_id}`.
3. Success → commit; failure → revert card + toast (`ERR_*` code) with Retry button.
4. Won stage drop → confirm sheet: "ডিল জেতা হয়েছে" + optional **Create dues record** (FR-307) → routes to `/app/dues/new?deal=`.
5. Lost stage drop → reason-code select (FR-306) required.

**Contact import** (`/app/contacts → Import`):
1. Download template → upload .xlsx/.csv → column mapping (auto-guess, always editable) → preview table with per-row validity → dedupe choices (skip/merge) → run.
2. Async job (04_TRD §6): progress bar polls `GET /imports/{id}`; result screen: imported / skipped / **row-level error report downloadable — never silent partials** (SRS §7).

**Payment entry** (`/app/dues/[id]`):
1. Amount, method (cash/bKash/Nagad/bank), date, optional receipt photo → save → balance recomputes (server-side, derived) → timeline entry + count-up animation (03_UI_Spec §5).
2. Over-amount payment → inline error, blocked.

**WhatsApp capture** (webhook → UI):
1. Inbound → contact matched/created → message in thread → if no open deal: action chip "ডিল বানান" with suggested name (heuristic; fallback phone) → confirm/correct → deal created in default pipeline, stage 1.

## 4. Required States — every screen ships all four

| State | Rule |
|---|---|
| **Loading** | Skeleton matching final layout if fetch >300ms (SRS §4.4); never a centered spinner page |
| **Empty** | Teaching copy (FR-1003) in current language + the single next action's button (e.g., empty pipeline → "প্রথম ডিল বানান") |
| **Error** | API error → toast with machine-code-mapped message + Retry where safe; form errors inline at field; 5xx → "কিছু একটা সমস্যা — আবার চেষ্টা করুন" |
| **Permission-denied** | 403 → friendly panel: what's needed + who to ask; never a raw error |

## 5. Notifications & Degrade Paths

- **PWA push (FR-403):** Android (installed or not, after permission) + iOS **≥16.4 with home-screen install**. 
- **iOS <16.4 or uninstalled:** degrade to in-app notification center (bell, unread count) + WhatsApp reminder to the user (FR-403 fallback) — **this is the locked resolution of SRS §8.7**.
- Offline: GETs served from SW cache with "অফলাইন" banner; notes/tasks mutations queue and flush on reconnect; WhatsApp sends show queued state and require network (TECH §8).

## 6. Navigation Rules

- Mobile: bottom tab bar (Today, Pipeline, Contacts, Inbox, More); More → dues/reports/settings. Desktop: left rail, collapsible.
- Max **2 clicks** to any core action (SRS §4.1); back always returns to prior list preserving filters.
- Destructive actions (delete contact, remove member, cancel subscription): typed confirmation, then audit-logged (FR-905).
