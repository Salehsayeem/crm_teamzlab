# Bikri — Sales CRM SaaS: Planning Docs

New general-purpose **sales CRM SaaS** — Bangladesh first, global later. Python (FastAPI) backend, Next.js frontend, Bangla/English, WhatsApp-first, bKash/Nagad billing.

**Date:** 29 Nov 2026 · **Status:** Planning approved by founder direction (general sales CRM · commercial SaaS · BD-first)

## Read in this order

**Agent-facing context architecture (the 6-doc set — coding agents start here; root [CLAUDE.md](../CLAUDE.md) / [.cursorrules](../.cursorrules) enforce the order):**

| # | Doc | What's inside |
|---|---|---|
| 1 | [01_PRD.md](01_PRD.md) | Core problem, personas, MVP user stories (FR-mapped), success metrics, **strict Non-Goals (§5)** |
| 2 | [02_AppFlow.md](02_AppFlow.md) | Auth state machine, full route table with guards/milestones, action contracts, required loading/empty/error/denied states |
| 3 | [03_UI_Spec.md](03_UI_Spec.md) | Exact hex palette (light+dark, AA-checked), typography incl. Bengali leading rule, spacing/radius/motion tokens, component states |
| 4 | [04_TRD.md](04_TRD.md) | Locked stack versions, folder structure, third-party API surfaces, security constraints, perf budgets |
| 5 | [05_Schema.md](05_Schema.md) | Full relational schema (tables/columns/indexes/phase tags), RLS + `SET LOCAL` + pooling contract, auth flow |
| 6 | [06_Plan.md](06_Plan.md) | Atomic dependency-ordered checklist P0–P4; agents tick + note after every step |

**Business/requirement background (read the 6 first; these explain "why"):**

| # | Doc | What's inside |
|---|---|---|
| 1 | [RESEARCH.md](RESEARCH.md) | Live-checked market size, competitor pricing (Pipedrive/Zoho verified Nov 2026), table-stakes vs unique features, ranked feature-gap/opportunity list, adoption-failure stats, **research limitations §9** |
| 2 | [BRS.md](BRS.md) | Business problem, vision/positioning, 18–54 personas, KPIs, pricing tiers, **A–Z go-to-market plan**, competitive strategy, risks, roadmap, **plan limitations §11** |
| 3 | [SRS.md](SRS.md) | Functional requirements (FR-IDs, MoSCoW), UX rules for the 18–54 band incl. motion spec, non-functional targets, external interfaces, acceptance criteria, **SRS limitations §8** |
| 4 | [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md) | Architecture (modular monolith), stack rationale, multi-tenancy + RLS, data model (ER), API conventions, jobs, security, frontend/animation system, CI/CD, milestones M0–M4, testing, **design limitations §14** |

## Limitations — read before acting

Every doc ends with an explicit limitations section ([RESEARCH §9](RESEARCH.md#9-research-limitations-read-before-acting-on-this-doc), [BRS §11](BRS.md#11-limitations-of-this-plan), [SRS §8](SRS.md#8-limitations-of-this-srs), [TECH §14](TECHNICAL_DESIGN.md#14-limitations-of-this-design)). Summary: research is partly training-knowledge (search tools were blocked), no primary interviews yet, financials deliberately absent, WhatsApp pricing/URLs must be re-verified at build time. Cross-doc review (29 Nov) added: Starter tier advertises email sync that ships post-launch in M3 ([BRS §11.7](BRS.md#11-limitations-of-this-plan)); iOS PWA push needs iOS 16.4+ while the SRS baseline is 15 ([SRS §8.7](SRS.md#8-limitations-of-this-srs)); multi-currency reporting undefined ahead of M4 global ([SRS §8.8](SRS.md#8-limitations-of-this-srs)); 99.5% uptime has no on-call/HA behind it yet ([TECH §14.9](TECHNICAL_DESIGN.md#14-limitations-of-this-design)); RLS + connection-pooling mode must be pinned before M0 ([TECH §14.7](TECHNICAL_DESIGN.md#14-limitations-of-this-design)).

## Next step

Founder reviews the 6-doc set ([01](01_PRD.md)–[06](06_Plan.md)). On approval, execution starts at [06_Plan.md P0.1](06_Plan.md) — the coding agent follows root [CLAUDE.md](../CLAUDE.md) (read-order + progress protocol) from there.
