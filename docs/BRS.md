# Business Requirements Specification (BRS)

**Project:** Sales CRM SaaS (working name: **"Bikri"** — বিক্রি, "sales" in Bangla)
**Version:** 1.0 · 29 Nov 2026
**Status:** Draft for founder review
**Related docs:** [RESEARCH.md](RESEARCH.md) · [SRS.md](SRS.md) · [TECHNICAL_DESIGN.md](TECHNICAL_DESIGN.md)

---

## 1. Introduction

### 1.1 Purpose
Define the business problem, market opportunity, product positioning, revenue model, and go-to-market plan for a new CRM SaaS launching in Bangladesh first, expanding globally later.

### 1.2 Scope
This document covers business requirements only. Functional/software requirements are in the SRS; system architecture is in the Technical Design doc.

### 1.3 Stakeholders
| Stakeholder | Interest |
|---|---|
| Founder (you) | Viable commercial SaaS, fast time-to-market |
| BD SME owners (18–54) | Stop losing leads; replace Excel/paper khata |
| Sales reps (22–35) | Less data entry, clear daily task list |
| Future global SMB users | Simple cheap CRM without seat tax |

## 2. Business Problem

1. **BD SMEs manage customers in Excel, paper ledgers, and WhatsApp chats.** Leads are lost, follow-ups are forgotten, and there is zero visibility into the pipeline. Owners cannot answer "how much business is pending this month?"
2. **Global CRMs are unusable for them:** English-only UI, credit-card-only billing, per-seat prices higher than a BD employee's daily wage, workflows designed for Western sales teams.
3. **Globally, CRM adoption fails** (<40% of companies reach >90% adoption) because CRMs demand manual data entry and offer overwhelming complexity. The market keeps buying CRMs and keeps not using them.

## 3. Product Vision & Positioning

> **"The 5-minute CRM for Bangla-speaking businesses. Capture from WhatsApp, track like a khata, pay with bKash."**

- **One-liner for the market:** WhatsApp-first sales CRM in Bangla, priced for small teams.
- **Not** a Salesforce competitor. We win on **onboarding time, language, payment rails, and price** — not feature count.
- **Positioning against Zoho Bigin / Pipedrive:** they translate their UI later; we are born here. Their billing needs a card; ours needs a phone. Their sales cycle assumes email; ours assumes WhatsApp.

## 4. Target Users (18–54 age band)

| Persona | Age | Profile | Key need |
|---|---|---|---|
| **The Owner-Manager** | 35–54 | Runs a real-estate agency / import business / school / agency with 2–15 staff. Excel + paper khata today. Moderate phone literacy. | See all deals and dues at a glance; zero learning curve |
| **The Young Sales Rep** | 22–30 | Facebook/WhatsApp-native, phone-first, hates admin work. | Today's task list, one-tap logging, no forms |
| **The Freelancer/Solo** | 24–40 | One-person agency/service business, client follow-up chaos. | Simple contact + follow-up reminders, free tier |
| **The Team Lead** | 28–45 | Manages 3–10 reps, reports to owner. | Rep performance, pipeline view, assignments |

**Design mandate (flows into SRS):** the 35–54 owner must be able to complete core flows (import contacts, move a deal, see dues) **without training**. UI language switchable bn/en; large touch targets; Bengali numerals option; voice-of-app in simple Bangla, not translated English idioms.

## 5. Business Objectives & Success Metrics

| # | Objective | Metric | 12-month target |
|---|---|---|---|
| B1 | Prove activation | % of signups importing ≥10 contacts & creating ≥3 deals in week 1 | ≥ 40% |
| B2 | Prove retention | Month-2 logo retention | ≥ 60% |
| B3 | Revenue | MRR (BD + global) | ৳8–10L equivalent (~$7–9K) |
| B4 | Efficient growth | CAC payback | ≤ 3 months |
| B5 | Product quality | Weekly active / signed-up (WAU) | ≥ 45% |
| B6 | Supportability | Support tickets per 100 MAU | ≤ 5 |

## 6. Pricing & Revenue Model

| Tier | Price (BD) | Price (global) | Limits | Purpose |
|---|---|---|---|---|
| **Free** | ৳0 | $0 | 2 users, 250 contacts, 1 pipeline | Acquisition, network effect |
| **Starter** | ৳499/user/mo (bKash/Nagad) | $4.9/user/mo | 5 users, unlimited contacts, email sync, WhatsApp capture (limited) | Most BD SMEs land here |
| **Pro** | ৳999/user/mo | $9.9/user/mo | Unlimited users, automations, WhatsApp at volume, reports, API | Growing teams |
| **Business** | ৳2,499/user/mo | $24.9/user/mo | Roles/permissions depth, audit log, priority support, SSO later | Agencies, exporters |

- Annual billing = 2 months free.
- **Flat free tier breaks the seat tax perception.** Starter undercuts Pipedrive's $14 floor by ~65%.
- Later add-ons (not at launch): SMS campaigns, AI assistant credits, white-label for agencies.

## 7. Go-To-Market Plan (A–Z)

### Phase 0 — Foundation (weeks 1–6, parallel with build)
- Domain + brand (name candidates, check trademark + .com/.com.bd, social handles).
- Landing page (bn/en) with waitlist + WhatsApp CTA button.
- 10 design-partner interviews with real SMEs (real-estate, coaching centers, importers, agencies). Promise: free Pro for 12 months in exchange for weekly feedback.
- BASICS: business registration, trade license, bank account, bKash/Nagad merchant onboarding (lead time 2–4 weeks — start now).

### Phase 1 — Private Beta (weeks 7–12)
- Onboard 10–20 design partners personally (founder-led onboarding over WhatsApp/call).
- Instrument activation funnel (signup → import → first deal → week-2 return).
- Fix the top 3 onboarding blockers found in session recordings.
- Collect 10 testimonials + 5 screen-recorded stories (Bangla) — this is the launch ad material.

### Phase 2 — Public Launch (weeks 13–16)
- **Launch content:** Bangla demo video (60s, WhatsApp-style storytelling), pricing page, help-center with 20 Bangla how-to articles (SEO seeds).
- **Channels, in order of expected ROI:**
  1. **Facebook** — BD's real internet. BD SME/entrepreneur groups (real estate, e-commerce, agency groups), boosted posts targeting business-page admins, retargeting waitlist.
  2. **WhatsApp referral loop** — every deal card shared with a customer carries a subtle "Powered by Bikri" link; customer-side Contacts-via-WhatsApp invites.
  3. **Local SEO** — "CRM সফটওয়্যার বাংলাদেশ", "বিক্রয় ব্যবস্থাপনা সফটওয়্যার" — near-zero competition keywords.
  4. **Partnerships** — CA firms, business consultants, and web agencies serving SMEs: 20% recurring referral.
  5. **Communities** — BASIS events, Startup Dhaka, tech meetups; founder-led demos.
  6. **Marketplaces** — later: Google Workspace Marketplace, Zapier (global phase).
- **Launch offer:** first 100 paid accounts lock Starter at ৳399/mo forever.
- Target: 500 signups, 50 paying in first 60 days post-launch.

### Phase 3 — Traction & Global Seeds (months 5–12)
- Double down on the single best-performing channel; kill the rest.
- Vertical landing pages (real-estate CRM, coaching-center CRM, travel-agency CRM — same product, tailored pipelines/templates).
- Ship the global slice: English-first marketing site, Stripe billing, Pipedrive/HubSpot importers (migration tools = cheapest global acquisition).
- Content engine: 2 Bangla business-methods posts/week + 1 English CRM-comparison post/week.
- Milestone review at month 12: BD MRR vs global MRR decides 2027 resource split.

### GTM principles
- **Do founder-led sales until ৳5L MRR** — no hires before that.
- **Onboarding IS marketing:** every user call is recorded into a Bangla tutorial.
- **Never compete on feature count.** Compete on "usable in 5 minutes without calling anyone."

## 8. Competitive Strategy

| Rival type | Their weakness | Our counter |
|---|---|---|
| Global SaaS (HubSpot/Pipedrive/Zoho) | English, cards, price, complexity | Language + bKash + ⅓ price + WhatsApp capture |
| Excel/paper (the real competitor) | No visibility, lost leads | 1-click Excel import; khata-style due view |
| Local custom software shops | Slow, expensive, per-project, no updates | Self-serve SaaS, transparent pricing, always improving |
| Other BD SaaS (bookkeeping tools) | They do accounts, not sales pipeline | Stay narrowly the *sales* tool; integrate later |

**Moat accrual (in order):** Bangla UX quality → WhatsApp integration depth → local payment rails → BD business-template library → data network effects (shared deal templates per industry).

## 9. Risks & Mitigation

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| WhatsApp API policy changes / cost | Medium | High | Abstract messaging layer; Messenger + SMS fallback; official Cloud API from day 1 |
| Zoho/Bigin launches Bangla UI | Low–Med | High | Win on WhatsApp depth + local billing + support before they notice BD |
| Payment gateway friction | Medium | Medium | Support both bKash & Nagad + manual invoice fallback for early customers |
| Low willingness to pay | Medium | High | Anchor pricing vs. one lost deal, not vs. software; annual plans; founder-led onboarding |
| Solo-founder bandwidth | High | Medium | Ruthless MVP scope (see SRS MoSCoW); design partners do QA |
| Copycat local clone | Medium | Medium | Speed + brand + integration depth; moat list in §8 |

## 10. Roadmap (business view)

| Phase | When | Ship | Success gate |
|---|---|---|---|
| M0 Foundations | Wk 1–3 | Auth, workspace, contacts, import | Founder uses it daily |
| M1 MVP | Wk 4–10 | Pipeline, deals, tasks, reminders, dashboard, bn/en | Design partners active |
| M2 Differentiators | Wk 11–16 | WhatsApp capture, dues/khata view, bKash billing, landing + launch | Public launch, 50 paying |
| M3 Retention | Mo 5–7 | Automations, email sync, mobile PWA polish, reports v2 | M2 retention ≥ 60% |
| M4 Global slice | Mo 8–12 | Stripe, English-first site, migration importers | First 10 global paying |

## 11. Limitations of This Plan

1. **No primary market research yet.** Personas, pricing, and channel priorities are hypothesis-driven (research limitations: [RESEARCH.md §9](RESEARCH.md#9-research-limitations-read-before-acting-on-this-doc)). The design-partner interviews in Phase 0 are the validation mechanism — treat ৳499/৳999 pricing as a starting bet, revisit after 10 interviews.
2. **Financial projections are deliberately absent.** Without real conversion data, an Excel revenue model would be fiction. Build it after Phase 2 with actual activation numbers. Note the Phase-2 launch offer (৳399/mo locked **forever** for 100 accounts, §7) was set before any unit-economics modeling — keep it capped at 100 accounts and re-review the margin before promoting the offer further.
3. **Founder bandwidth is assumed as 1 person (+ contractors).** If a team exists, phases compress — but do not compress Phase 0 interviews; they are the cheapest risk reduction available.
4. **Regulatory items not covered:** trade license type, VAT on SaaS, data protection obligations (BD has no dedicated data-protection law as of writing — but global expansion pulls in GDPR). Get an accountant/lawyer review before launch.
5. **WhatsApp costs are estimated, not quoted.** Meta's per-conversation pricing changes often; unit economics must be re-run at integration time.
6. **The plan assumes product-led growth works in BD.** If SME buyers turn out to need hand-selling (plausible), shift budget from ads to a small telesales/onboarding function at Phase 2, not later.
7. **The Starter tier advertises "email sync" (§6), but email sync ships in M3 (months 5–7), after the M2 public launch.** Either ship a minimal sync by launch or pull the line from the tier table until it exists — advertising a capability the product lacks on day one destroys exactly the trust the brand runs on.
