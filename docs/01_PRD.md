# 01 — Product Requirements Document (PRD)

**Bikri** — WhatsApp-first sales CRM for Bangla-speaking SMBs. Bangladesh first, global later.
**Source of truth chain:** BRS.md (business) → SRS.md (requirements) → this doc (agent-facing distillation). Where this doc and SRS disagree, **SRS wins** — flag the discrepancy, don't silently pick.
**Read with:** [02_AppFlow.md](02_AppFlow.md) · [03_UI_Spec.md](03_UI_Spec.md) · [04_TRD.md](04_TRD.md) · [05_Schema.md](05_Schema.md) · [06_Plan.md](06_Plan.md)

---

## 1. Core Problem

1. BD SMEs (real estate, coaching, import, agencies) manage customers in Excel, paper khata, and WhatsApp chats → leads lost, follow-ups forgotten, zero pipeline visibility.
2. Global CRMs are unusable for them: English-only UI, credit-card-only billing, $14+/seat pricing, Western sales workflows.
3. CRMs industry-wide fail on adoption (<40% of companies reach >90% adoption) — manual data entry and complexity kill usage.

**Our wedge:** win on onboarding time (5 min), language (bn/en), payment rails (bKash/Nagad), and price — **never on feature count**.

## 2. Target Personas

| Persona | Age | Tech profile | What they must be able to do unaided |
|---|---|---|---|
| Owner-Manager | 35–54 | Excel + paper khata; moderate phone literacy | Import contacts from Excel, move a deal, see dues — **no training** |
| Sales Rep | 22–30 | WhatsApp/FB-native, phone-first | See today's tasks, log a call, reply on WhatsApp — one hand, 360px screen |
| Freelancer/Solo | 24–40 | Mixed | Set up alone on the Free tier in <5 min |
| Team Lead | 28–45 | Mixed | Assign tasks, view rep performance |
| Staff Admin (ours) | — | Internal | Audited support impersonation (FR-909) |

## 3. MVP User Stories (by epic; FR-IDs refer to SRS §3)

### Epic A — Accounts & Workspace (M0)
- A1 (FR-101): As a BD business owner, I sign up with my phone number and a 6-digit OTP — no email or card required.
- A2 (FR-102): My signup creates my Workspace; I am its Owner.
- A3 (FR-103/104): I invite my team by phone; they join via link; roles are Owner/Admin/Member/Viewer.
- A4 (FR-105): I switch the whole app between বাংলা and English instantly; Bengali numerals for money is a toggle.
- A5 (FR-106): I can reset my password and log out all my sessions.

### Epic B — Contacts (M0)
- B1 (FR-201/202): I store contacts with phone (the key field), email, company, tags, custom fields.
- B2 (FR-203): I download a template, paste my Excel rows, map columns, preview, and import with dedupe on phone/email — **0 silent losses**.
- B3 (FR-204/206): I export everything to CSV anytime (always visible — anti-lock-in promise); I bulk-assign, tag, soft-delete.
- B4 (FR-207): From one contact page I see every deal, task, call, message, payment ever — one scroll.

### Epic C — Pipeline & Deals (M1)
- C1 (FR-301): I create pipelines with editable stages (3–15) and run several at once.
- C2 (FR-302/303): I move deal cards between stages by drag-and-drop; the move is optimistic and animated ≤250ms (FR-304).
- C3 (FR-306): Lost deals record a reason code.
- C4 (FR-307): Winning a deal offers one-tap creation of a dues (khata) record.

### Epic D — Activities & Today (M1)
- D1 (FR-401/402): As a Rep, my default screen is **Today**: overdue first, then due-today tasks and follow-ups — each with one-tap Done / Call / WhatsApp.
- D2 (FR-404): After a call I log outcome, duration, notes in ≤3 taps.
- D3 (FR-403, S-tier M3): Reminders reach me as PWA push on Android/iOS ≥16.4 installed; otherwise in-app + WhatsApp fallback.

### Epic E — WhatsApp (M2)
- E1 (FR-501): An inbound WhatsApp from an unknown number auto-creates a contact and parks a lead-inbox entry <10s.
- E2 (FR-502/503): I read the thread on the contact page, reply from there, and one tap turns the chat into a deal with an AI-suggested name (manual-correctable, fallback = phone).
- E3 (FR-504–506, S-tier M3): Team inbox with assignment, Bangla quick replies, opt-out-respecting broadcasts.

### Epic F — Dues/Khata (M2)
- F1 (FR-601): I record a sale with total + advance; balance computes itself; installments add entries.
- F2 (FR-602): I log payments (cash/bKash/Nagad/bank) with a receipt photo; balance = total − Σ(payments), never stored, always derived.
- F3 (FR-603): The Dues screen shows total outstanding, overdue, per-customer aging.
- F4 (FR-604/605, S-tier M3): WhatsApp payment reminder (Bangla template); PDF statement per customer.

### Epic G — Dashboard & Reports (M1 core, M3 depth)
- G1 (FR-801): Home shows 4 numbers (pipeline value, won this month, tasks today, total dues) + one funnel chart, <1.5s.
- G2 (FR-803/804, M3): Rep performance (permission-gated), CSV/PDF exports.

### Epic H — Billing & Plans (M2)
- H1 (FR-902/904): 14-day Pro trial, no card; after it, Free-tier limits apply but data is kept.
- H2 (FR-903): Owner pays with bKash/Nagad (BD) or card/Stripe (global); manual invoice fallback exists; plan limits are enforced server-side.

### Epic I — Onboarding (M1)
- I1 (FR-1001/1002): Wizard: language → business type → sample pipeline → import (or 5 demo contacts) → invite — **first deal possible in <5 min**.
- I2 (FR-1003): Every empty state teaches the next action in the current language.

## 4. Success Metrics (activation funnel = signup → import ≥10 contacts → ≥3 deals → week-2 return)

| # | Metric | Target (12 mo) |
|---|---|---|
| B1 | Week-1 activation (≥10 contacts & ≥3 deals) | ≥ 40% |
| B2 | Month-2 retention | ≥ 60% |
| B3 | MRR | ~$7–9K equivalent |
| B5 | WAU / signups | ≥ 45% |
| B6 | Tickets per 100 MAU | ≤ 5 |

## 5. Out of Scope — Non-Goals (strict; do not build these without a founder-approved doc change)

**Never in v1:** marketing automation · helpdesk/ticketing · telephony/voice · accounting · native iOS/Android apps (PWA only) · quote/CPQ · e-signature · sandboxes · white-label · SMS campaigns · gamification · territory management · SSO · offline-first full sync (only the scoped GET + notes/tasks queue of TECH §8).

**Explicitly deferred (locked decisions — do not pull forward):**
- **Email sync** is M3 (months 5–7) — it must not appear as a live feature before then (BRS §11.7 trust rule).
- **Multi-currency:** v1 is **one currency per workspace** (default BDT); per-deal currency is out until the M4 global slice re-opens it (resolves SRS §8.8).
- **Public API + webhooks for third parties** is M4 (FR-906).
- **AI beyond capture-name suggestion** (FR-503): no AI copilots, no AI reports in v1.
- **Uptime SLA in marketing/pricing:** forbidden until M3+ (TECH §14.9).
- Google OAuth (FR-107) and 2FA (FR-108) are S-tier: only after M2.

**Rule for the agent:** if a task seems to require a non-goal, stop and surface the conflict in chat instead of implementing it.
