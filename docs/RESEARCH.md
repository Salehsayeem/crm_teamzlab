# CRM Market & Product Research Findings

**Date of research:** 29 November 2026
**Purpose:** Input for BRS / SRS / Technical Design of a new general-purpose sales CRM SaaS (Bangladesh-first, global-later).

---

## 1. Market Size & Growth

| Metric | Value | Source |
|---|---|---|
| Global CRM market size (2024) | **$101.41B** | Fortune Business Insights (via Wikipedia) |
| Projected size (2032) | **$262.74B** | Fortune Business Insights |
| CAGR (2024–2032) | **12.6%** | Fortune Business Insights |
| Bangladesh IT/ITES local market | **$1.4B** (FY 2020-21) | BASIS / Daily Observer |
| Bangladesh IT/ITES exports | **$1.3B** (FY 2020-21) | BASIS / Khaleej Times |
| Bangladesh ICT employment | 1M+ jobs | BASIS |
| Bangladesh offshore ranking | Gartner Top-30 countries for offshore services (2010-11) | Gartner |

**Interpretation:** The CRM category is proven, large, and still growing double-digit. Nobody dominates the Bangladesh SME segment — the market there is Excel, notebooks, and Facebook Messenger.

## 2. Adoption Is the Real Enemy (Why CRMs Fail)

| Stat | Source |
|---|---|
| Fewer than **40%** of companies had end-user adoption above 90% | CSO Insights, survey of 1,275 companies (via Destination CRM) |
| Gartner estimated **$2B+ spent on CRM software that was not used** | Gartner (2003, via Wikipedia) |
| **4 out of 5** senior executives said their biggest challenge was getting staff to use installed systems | UK survey, via Destination CRM |
| **43%** of respondents use less than half of their CRM's functionality | UK survey, via Destination CRM |

**Implication for the product:** The #1 design constraint is not features — it is reducing the cost of data entry and making the app usable by a non-technical owner. Every requirement in the SRS is subordinate to this.

## 3. Competitor Pricing (checked on vendor websites, Nov 2026)

| Product | Free tier | Entry paid | Mid tier | Top tier | Notes |
|---|---|---|---|---|---|
| **Pipedrive** | ❌ (14-day trial) | $14/seat/mo (Lite, annual) | $24 (Growth) / $49 (Premium) | $69 (Ultimate) | From pipedrive.com/pricing; add-ons $13–41 |
| **Zoho CRM** | ✅ 3 users free | Standard / Professional (annual billing; ~$14 / ~$23 classic range) | Enterprise | Ultimate | From zoho.com; 28 languages; INR billing supported; Bigin = micro-SMB brand |
| **HubSpot** | ✅ Free tools | Starter (~$15–20/seat) | Pro (~$90–100/seat) | Enterprise (~$150+) | *Training knowledge — verify at launch; pricing page is JS-rendered* |
| **Freshsales** | ✅ Free tier | Growth (~$9–15) | Pro (~$39–47) | Enterprise (~$59–79) | *Training knowledge — pricing page timed out* |
| **Salesforce** | ❌ | Essentials ~$25/user | Pro ~$80–100 | Enterprise ~$165+ | *Training knowledge* |
| **Close** | ❌ | $49/seat | $99/seat | — | *Training knowledge* |

**Pricing conclusions:**
- The global entry floor is ~$14/seat (Pipedrive). Free tiers exist (Zoho 3 users, HubSpot, Freshsales) and are the standard acquisition weapon.
- Per-seat pricing is universally resented in small teams ("seat tax").
- **Our opportunity:** a real free tier + entry tier around $4–5/user (BD: ৳500–600) with bKash/Nagad billing — undercuts everyone, removes the credit-card barrier.

## 4. Common Features ("Table Stakes") — every major CRM has these

**Contacts & Accounts**
- Contact/company records with custom fields, dedupe on create, bulk edit, tags/segments, CSV/Excel import & export, activity timeline per record.

**Leads & Pipeline**
- Lead capture (web forms, manual, import), lead-to-deal conversion, deal records with value/currency/close date/owner, multiple pipelines, customizable stages, drag-and-drop Kanban board, list/table view with filters and saved views.

**Activities**
- Tasks with due dates, calls logged, meetings/calendar sync (Google/Outlook), notes, reminders, activity feed per contact & deal.

**Email**
- 2-way email sync (Gmail/Outlook), email templates, send/receive from CRM, open/click tracking on paid tiers.

**Automation**
- Workflow rules (when X then Y), lead assignment rules, follow-up reminders, email sequences/drip (paid tiers).

**Reporting**
- Standard dashboards (pipeline value, win rate, forecast), custom reports, filters, export to CSV/PDF, goals/targets per rep.

**Admin & Platform**
- Users & roles with permissions (RBAC), audit logs, API access, webhooks, 500+ integration marketplaces (Pipedrive/Zoho), mobile apps (iOS/Android), data security (TLS, encryption at rest), sandboxes (top tiers), multi-currency.

## 5. Differentiating / Unique Features (who leads)

| Feature | Leader(s) | Tier where it appears |
|---|---|---|
| AI sales assistant (predict deal outcome, best contact time, sentiment) | Zoho (Zia), HubSpot | Mid/Enterprise |
| **AI agents** (build & deploy agents that execute sales tasks) | Zoho (2025-26 push) | Standard+ |
| Meeting intelligence (pre-meeting brief, transcript, auto CRM updates) | Pipedrive (Nova, new) | Lite+ (2026) |
| AI report generation from text prompts | Pipedrive | Lite |
| Cadences (multichannel follow-up sequences) | Zoho | Standard |
| CPQ / quotes & e-signatures | Pipedrive Premium, Zoho Professional | Mid |
| Lead routing & scoring, data enrichment | Pipedrive Premium, Zoho | Mid |
| Inventory management (invoices, POs) | Zoho Professional | Mid |
| Territory management, journey orchestration | Zoho Enterprise | High |
| Customer portals | Zoho Enterprise | High |
| Gamification for sales teams | Salesforce | Enterprise |

## 6. 2025–2026 Trends

1. **AI agents replacing AI suggestions** — vendors moved from "insights" to agents that *do* the work (log calls, draft replies, update fields). Pipedrive Nova auto-updates CRM after meetings.
2. **Meeting intelligence** built in (transcription → CRM updates).
3. **Simplicity as positioning** — Zoho ships Bigin explicitly "for businesses moving from spreadsheets"; Pipedrive markets "no admin, focus on selling."
4. **WhatsApp/messaging as a sales channel** — Pipedrive sells a WhatsApp Business integration add-on; in emerging markets this is the primary channel, not an add-on.
5. **No-code customization** — self-service kiosks, custom modules, wizards (Zoho).
6. **MCP/API-first** — Pipedrive ships an MCP server (AI-tool connectivity) in 2026.

## 7. Feature Gap Analysis — where existing CRMs fail

### Global gaps (from complaint/review patterns and market structure)
1. **Manual data entry burden** — the #1 complaint for two decades; auto-capture remains shallow.
2. **Seat-tax pricing** — small 1–5 person teams pay enterprise-style per-seat sums for basics.
3. **Complexity onboarding** — HubSpot/Zoho need training + consultants; setup abandonment is common.
4. **Weak mobile experience** — most CRMs are desktop-first with a degraded mobile app.
5. **Locked-in ecosystems** — export is hard, pricing pages hide limits, bait-and-switch tiering.

### Bangladesh / emerging-market gaps (nobody serves these)
1. **No Bengali UI** in any major CRM (Zoho supports 28 languages — Bengali is not one).
2. **WhatsApp/Messenger is the actual sales channel** in BD SMEs (Facebook-based selling), yet CRMs treat messaging as a premium add-on.
3. **No bKash/Nagad/Rocket billing** — international CRMs need credit cards, which most BD SMB owners don't have.
4. **Excel/ledger-shaped workflows** — BD owners live in Excel and paper ledgers (khata); CRMs don't import from that mental model.
5. **Cash + installment sales culture** — BD commerce runs on advance/partial payments and due-tracking (baki khata); Western CRMs have no payment/due tracking at all.
6. **Offline/connectivity tolerance** — patchy internet; CRMs assume always-online.
7. **Local support & onboarding** — no vendor offers Bangla-language support or local onboarding partners.

### Ranked opportunity list (pain × neglect)
| # | Opportunity | Why it wins |
|---|---|---|
| 1 | Bangla-first UI + Bangla support | Zero competition; instant trust |
| 2 | WhatsApp/Messenger contact & deal capture | Matches how BD actually sells |
| 3 | bKash/Nagad local billing | Removes the only payment barrier |
| 4 | Simple flat-ish pricing, free forever tier | Counter-positioning vs seat tax |
| 5 | Excel-ledger import + "khata-style" due tracking | Speaks the owner's mental model |
| 6 | Mobile-first (app-like PWA) | BD is mobile-first internet |
| 7 | Auto data capture (AI: log calls, parse messages into deals) | Attacks the #1 global complaint |
| 8 | 5-minute onboarding with sample pipeline | Attacks adoption failure |

## 8. Sources

- Pipedrive pricing: https://www.pipedrive.com/en/pricing (accessed 29 Nov 2026)
- Zoho CRM pricing: https://www.zoho.com/crm/zohocrm-pricing.html (accessed 29 Nov 2026)
- HubSpot pricing page: https://www.hubspot.com/pricing/crm (accessed 29 Nov 2026; JS-rendered, tiers from training knowledge)
- CRM market size: Fortune Business Insights, via https://en.wikipedia.org/wiki/Customer_relationship_management (accessed 29 Nov 2026)
- Adoption statistics: Destination CRM "Demystifying CRM Adoption Rates" (2006), via Wikipedia
- Bangladesh IT sector: https://en.wikipedia.org/wiki/Information_technology_in_Bangladesh (accessed 29 Nov 2026)

**Note:** Web search/agent tools were unavailable in this session; research used direct page fetches + training knowledge (cutoff June 2026). Items marked *training knowledge* must be re-verified before use in investor materials.

## 9. Research Limitations (read before acting on this doc)

1. **Search engine access was blocked in this session.** Only 4 pages were fetched live (Pipedrive, Zoho, HubSpot pricing, Wikipedia ×2). No G2/Capterra/Reddit complaint mining was done — the "feature gap" list in §7 is derived from market structure + known complaint patterns in training data, **not from fresh user-review scraping**. Before positioning is finalized, run 15–20 real interviews with BD SMEs (this is already GTM Phase 0) and a G2/Capterra review sweep.
2. **Freshsales / Salesforce / Close / HubSpot prices are training knowledge (cutoff June 2026)** — 5 months old at writing. Pipedrive and Zoho numbers are live-verified. Re-check all before investor use.
3. **Bangladesh SME market sizing is indirect.** The $1.4B figure is the whole IT/ITES *local market*, not "CRM spend in BD" — no public number exists for that. TAM/SAM/SOM in the BRS are top-down estimates, not survey data.
4. **WhatsApp API pricing/policy is a moving target** (Meta revises per-conversation pricing several times a year). Numbers in the tech doc must be re-checked at integration time.
5. **No competitor teardown of local BD software** (LeadSoft, Atlas, etc.) was done — only category-level knowledge. If a local incumbent has real distribution, the GTM plan's differentiation needs revision.
6. **Adoption-failure statistics are dated** (2003–2006 era, cited because they are the canonical ones). Directionally still true, but cite carefully.
