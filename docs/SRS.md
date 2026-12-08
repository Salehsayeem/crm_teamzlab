# Software Requirements Specification (SRS)

**Project:** Bikri — Sales CRM SaaS
**Version:** 1.0 · 29 Nov 2026
**Conforms to:** IEEE 830-style structure (adapted)
**Related docs:** [BRS.md](BRS.md) · [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md) · [RESEARCH.md](RESEARCH.md)

---

## 1. Introduction

### 1.1 Purpose
Specify functional and non-functional requirements for the MVP and early releases of the CRM, to the level needed to start implementation planning.

### 1.2 Scope
Bikri is a multi-tenant web application (plus installable PWA) for small businesses to manage contacts, sales pipelines, follow-up activities, WhatsApp conversations, and customer dues, in Bangla or English, billed locally (bKash/Nagad) or globally (card/Stripe).

**Out of scope for MVP (v1):** marketing automation, ticketing/helpdesk, telephony/voice, accounting, mobile-native apps (PWA only), quote/CPQ, e-signature, sandbox environments.

### 1.3 Definitions
- **Workspace:** an isolated tenant = one business account.
- **Deal:** a sales opportunity moving through pipeline stages.
- **Dues:** money a customer owes after partial payments (khata model).
- **Capture:** automatic creation of a contact/deal from an inbound WhatsApp message.

### 1.4 User classes (see BRS §4 personas)
Owner-Manager (low tech tolerance), Sales Rep (mobile-first), Team Lead, Solo Freelancer, Workspace Admin (usually the Owner), System Admin (our staff, for support impersonation — audited).

## 2. Overall Description

### 2.1 Product perspective
Standalone SaaS. Integrations: WhatsApp Cloud API, e-mail (Gmail/Outlook via OAuth or SMTP/IMAP), bKash/Nagad merchant APIs, Stripe (global), Google/Outlook calendar.

### 2.2 Operating environment
Modern browsers (last 2 versions, Chrome-dominant BD market), Android-first PWA, desktop responsive ≥360px viewport. Assumption: intermittent 3G-class connectivity; UI must tolerate it.

### 2.3 Design constraints
FastAPI + PostgreSQL backend; Next.js frontend; i18n (bn/en) mandatory from first release; multi-tenancy via shared schema + tenant scoping; everything reversible (data export always available — anti-lock-in as brand promise).

## 3. Functional Requirements

Priority legend: **M** = Must (MVP), **S** = Should (v1.1), **C** = Could (later).

### 3.1 Accounts & Workspace
| ID | Requirement | Pri |
|---|---|---|
| FR-101 | Signup with phone (BD) or email; OTP verify for phone | M |
| FR-102 | A signup creates a Workspace; creator = Owner role | M |
| FR-103 | Invite teammates by phone/email; join via link; seat count enforced by plan | M |
| FR-104 | Roles: Owner / Admin / Member / Viewer (see FR-901 matrix) | M |
| FR-105 | Language switch bn/en per user; Bengali numerals toggle | M |
| FR-106 | Profile, password reset, session logout-all | M |
| FR-107 | Google OAuth login | S |
| FR-108 | 2FA (TOTP) | S |

### 3.2 Contacts & Companies
| ID | Requirement | Pri |
|---|---|---|
| FR-201 | Contact CRUD: name, phone(s), email, company, address, tags, owner, custom fields | M |
| FR-202 | Company/organization records linked to contacts | M |
| FR-203 | Excel/CSV import with column mapping, preview, dedupe on phone/email; **mandatory template download** (BD users arrive from Excel) | M |
| FR-204 | Export all contacts to CSV/Excel anytime | M |
| FR-205 | Duplicate detection & merge UI | S |
| FR-206 | Bulk actions: assign owner, tag, delete (soft) | M |
| FR-207 | Contact 360 timeline: every call, message, deal, note, payment in one scroll | M |
| FR-208 | vCard scan/import via mobile camera (OCR) | C |

### 3.3 Leads & Pipeline
| ID | Requirement | Pri |
|---|---|---|
| FR-301 | Pipelines with user-editable stages (min 3, max 15); multiple pipelines per workspace | M |
| FR-302 | Deal: title, value, currency (BDT default), stage, owner, expected close date, contact(s), source, custom fields | M |
| FR-303 | Kanban board with drag-and-drop stage moves; list view with filters + saved views | M |
| FR-304 | Deal move animations ≤250ms; optimistic UI update | M |
| FR-305 | Lead inbox: unqualified inbound captures parked here for triage | S |
| FR-306 | Deal lost/cancelled with reason code | M |
| FR-307 | Won-deal flow creates a "customer" link + optional dues record | M |
| FR-308 | Forecast view: per-stage weighted value, per-owner rollup | S |

### 3.4 Activities & Follow-ups
| ID | Requirement | Pri |
|---|---|---|
| FR-401 | Task with title, due date, assignee, link to contact/deal | M |
| FR-402 | **"Today" screen** for reps: due tasks + overdue + today's follow-ups, ordered, one-tap "done / call / WhatsApp" | M |
| FR-403 | Reminder push (PWA) + optional WhatsApp reminder to the *user* | S |
| FR-404 | Call log: manual entry (outcome, duration, notes) | M |
| FR-405 | Notes with @mentions of teammates | S |
| FR-406 | Google Calendar 2-way sync | S |
| FR-407 | Recurring tasks | C |

### 3.5 WhatsApp & Messaging (differentiator)
| ID | Requirement | Pri |
|---|---|---|
| FR-501 | Connect WhatsApp via official **WhatsApp Cloud API**; inbound messages create/update contact by phone number | M |
| FR-502 | Send message templates & free-form replies from contact page; full thread view in the contact timeline | M |
| FR-503 | **Capture-to-deal:** one tap turns a chat into a deal with a suggested name (AI: derive from message text; fallback = phone number) | M |
| FR-504 | Shared team inbox per workspace with assignment to teammates | S |
| FR-505 | Bulk broadcast to a tagged segment (template-approved, opt-out respected) | S |
| FR-506 | Quick replies (canned answers in Bangla) | S |
| FR-507 | Messenger (Facebook Page) integration, same model as FR-501–503 | S |
| FR-508 | SMS fallback for reminders | C |

### 3.6 Dues & Payments (khata differentiator)
| ID | Requirement | Pri |
|---|---|---|
| FR-601 | Dues record per customer: total, advance paid, installment entries, balance auto-calculated | M |
| FR-602 | Payment entry (amount, date, method: cash/bKash/Nagad/bank) with receipt image attach | M |
| FR-603 | Dues dashboard: total outstanding, overdue, per-customer aging | M |
| FR-604 | Payment reminder message to customer via WhatsApp (Bangla template) | S |
| FR-605 | PDF/share-link statement of account per customer | S |
| FR-606 | Record incoming payments against a deal, roll up to contact | S |

### 3.7 Automation
| ID | Requirement | Pri |
|---|---|---|
| FR-701 | Workflow rules: trigger (stage changed, task overdue, new capture) → action (assign, create task, send template, webhook) — max 3 triggers × 5 actions MVP | S |
| FR-702 | Follow-up sequence: N template messages on a schedule, cancels on reply | C |
| FR-703 | Assignment rules: round-robin / tag-based routing of new leads | S |

### 3.8 Dashboards & Reports
| ID | Requirement | Pri |
|---|---|---|
| FR-801 | Home dashboard: pipeline value, deals won this month, tasks due today, total dues — 4 numbers + one chart, loads <1.5s | M |
| FR-802 | Pipeline funnel chart (per pipeline, filtered by date/owner) | M |
| FR-803 | Rep performance: calls, tasks done, deals won, revenue (permission-gated) | S |
| FR-804 | Reports export CSV; dashboard PDF snapshot | S |
| FR-805 | Goal setting per rep per month | C |

### 3.9 Platform, Billing, Admin
| ID | Requirement | Pri |
|---|---|---|
| FR-901 | Permission matrix: object-level view/edit/delete per role; deals visible to owner+admins+assigned | M |
| FR-902 | Plans & limits enforced server-side (Free 2 users/250 contacts; Starter/Pro/Business per BRS §6) | M |
| FR-903 | Billing: bKash/Nagad (local) and card via Stripe (global); invoice history; manual invoice fallback for first customers | M |
| FR-904 | Trial: 14 days Pro features, no card required; downgrade to Free keeps data | M |
| FR-905 | Audit log: logins, deletes, exports, permission changes; visible to Owner | M |
| FR-906 | REST API (workspace-scoped) + webhooks for deal/message events | S |
| FR-907 | Importers: Zoho/HubSpot/CSV full migration | S |
| FR-908 | Data deletion on request (GDPR-ready erase) | S |
| FR-909 | System-admin support impersonation, dual-logged and user-visible banner | S |

### 3.10 Onboarding (adoption is the product)
| ID | Requirement | Pri |
|---|---|---|
| FR-1001 | First-run wizard: language → business type → sample pipeline auto-created → import contacts (or skip with 5 demo contacts) → invite teammate (skippable) | M |
| FR-1002 | Time-to-first-value target: **imported contacts + first deal < 5 minutes** | M |
| FR-1003 | Contextual help: every empty state explains what to do, in current language | M |
| FR-1004 | Re-importable template + Bangla video tutorials linked in-app | S |

## 4. UX Requirements (18–54 age band — BRS §4)

1. **Two reading levels:** Reps (22–30, app-native) and Owners (35–54, low tolerance). Rules that serve both: max 2 clicks to any core action; forms ≤5 visible fields; progressive disclosure for everything else.
2. **Mobile-first layouts** — primary flows (Today screen, WhatsApp thread, deal move, payment entry) must be fully usable one-handed on a 360px viewport.
3. **Language:** conversational Bangla written for business owners, not literal translations of English CRM jargon ("Deal" → "ডিল", "Pipeline" → "পাইপলাইন" accepted loanwords where Bangla is unnatural; glossary maintained in i18n files).
4. **Motion spec (all animations):**
   - Micro-interactions (buttons, taps): 100–150ms ease-out.
   - View/card transitions (deal drag, page): 200–250ms ease-in-out; drag ghost at 0.95 opacity.
   - Skeleton loaders on every data fetch >300ms; **no spinners on buttons after first paint**.
   - Number changes (dashboard totals) count up 300ms.
   - `prefers-reduced-motion` honored globally (transitions → instant).
   - Animation budget: ≤60fps, transform/opacity only (no layout properties).
5. **Accessibility:** WCAG 2.1 AA — contrast ≥4.5:1 (both bn/en), touch targets ≥44px, full keyboard navigability on desktop, focus rings never removed, form errors announced to screen readers.
6. **Trust cues for Owners:** money values in Bengali numerals option; explicit "saved" states; destructive actions require typed confirmation; export button always visible (anti-lock-in promise).

## 5. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-01 | Performance | API p95 < 300ms (CRUD), dashboard aggregate < 1.5s; LCP < 2.5s on mid-range Android over 3G Fast |
| NFR-02 | Scale | 10k workspaces, 1M contacts, 100 msg/day/workspace on a single DB node (vertical scale first) |
| NFR-03 | Availability | 99.5% monthly; maintenance window off 9am–9pm BST |
| NFR-04 | Security | TLS 1.2+; AES-256 at rest; bcrypt/argon2 passwords; OWASP Top-10 review pre-launch; per-request tenant scoping enforced server-side (see tech doc) |
| NFR-05 | Privacy | No customer data used for training/sharing; data export + erase (FR-904/908); audit of staff access (FR-909) |
| NFR-06 | Compatibility | Chrome/Edge/Firefox/Safari last 2 versions; Android 9+ PWA install; iOS Safari 15+ |
| NFR-07 | i18n | All UI strings externalized day 1; bn/en 100% coverage each release; RTL not required v1 |
| NFR-08 | Backup | Daily automated DB backup, 30-day retention, restore-tested quarterly |
| NFR-09 | Observability | Error tracking (Sentry), uptime checks, audit trail (FR-905) |
| NFR-10 | Rate limits | API: 60 req/min/user; WhatsApp send limited by Meta tiers; export ≤ 10k rows/request |

> Measured baseline (P4.6, 2026-12-08): app LCP **1,243 ms** on `/app` (dashboard, production build, Pixel-5 descriptor, CDP-emulated 3G Fast — 150 ms RTT / 1.6 Mbps down / 750 Kbps up — plus 4× CPU throttle, Playwright PerformanceObserver; budget 2,500 ms). Gate lives at `e2e/tests/lcp-budget.spec.ts`; re-baseline on stack upgrades per the validate-then-rebaseline pattern.

## 6. External Interfaces

1. **WhatsApp Cloud API** (Meta) — webhooks inbound, template messages outbound; token per workspace.
2. **Gmail API / Microsoft Graph or IMAP/SMTP** — email sync (S tier; not MVP).
3. **bKash Merchant (Tokenized checkout), Nagad merchant API** — subscription payment.
4. **Stripe Billing** — cards, global.
5. **Google Calendar API** — activity sync (S tier).
6. **Public REST API + webhooks** — FR-906.

## 7. Acceptance Criteria (per epic, summary)

- **Onboarding:** a new Owner with no help completes wizard → import → first deal in <5 min (tested with 5 non-technical users, bn UI).
- **Excel import:** a 500-row real-world BD Excel sheet (messy headers) imports with mapping + dedupe, 0 silent losses.
- **WhatsApp capture:** inbound message from unknown number creates contact + lead inbox entry <10s end-to-end.
- **Dues:** partial payments over 3 entries leave balance = total − Σ(payments); statement PDF matches UI to the paisa.
- **Permissions:** Member cannot read another rep's deal via API even if they know the ID (403).
- **Language switch:** bn↔en switches every screen without reload artifacts; no untranslated string in either language (CI check).

## 8. Limitations of This SRS

1. **UI designs/mockups do not exist yet** — UX requirements here are behavioral constraints, not visual specs. A Figma pass (or design-system build, see tech doc M0) must precede implementation of §4 items.
2. **WhatsApp template approval process is on Meta's side** — template copy (Bangla) must be drafted and submitted early; slippage here blocks FR-502/604.
3. **Volume limits** (NFR-02) are architecture targets, not load-test results; validate in M2.
4. **AI capture suggestions (FR-503) are heuristic/LLM-assisted and fallible** — the flow must always allow manual correction; accuracy target (>80% useful names) is a quality goal, not a guaranteed SLA.
5. **Not specified here:** detailed API contracts, DB schema, error-code catalog — these live in [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md) and the implementation plan that follows it.
6. Requirements marked **S/C** may move between releases; the MoSCoW split is current intent, not a contract.
7. **Reminder push (FR-403) cannot reach the iOS baseline this SRS itself sets.** NFR-06 allows iOS Safari 15+, but iOS delivers web push only from 16.4, and only to home-screen-installed PWAs. Either raise the iOS baseline for push features, or specify the degrade path for iOS 15–16.3 (in-app notification + the WhatsApp-reminder fallback FR-403 already allows).
8. **Multi-currency is half-specified.** Deals carry a currency (FR-302, BDT default) but there is no FX rule and no reporting-currency definition — dashboard aggregates (FR-801/802) summing mixed currencies is undefined. Scoping v1 to "one currency per workspace" is acceptable, but the decision must be explicit before M4 (global): BDT default is wrong for a US user.
9. **Export cap vs the anti-lock-in promise.** NFR-10 caps exports at 10k rows/request while §2.3 makes "export always available" a brand promise and Starter sells unlimited contacts. Workspaces above 10k contacts need a defined chunked-export path, or the promise breaks for exactly the customers who grew on the product.
10. **Screen-reader conformance in Bangla is harder to verify than in English.** WCAG 2.1 AA (§4.5) is enforced via tooling calibrated on English; Bengali screen-reader/TTS coverage is immature, so the pre-launch manual screen-reader pass needs a bn-specific scope and may have to accept partial coverage.
