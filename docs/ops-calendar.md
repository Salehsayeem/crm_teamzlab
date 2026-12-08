# Ops calendar — external verification chains (owner tracker)

This is a **living tracker for the founder**, not a design doc. Three approval chains sit entirely on the outside — Meta, Google, and the mobile-money providers — and each has a lead time measured in **weeks**. The project docs are blunt about it: Meta verification must start **week 1** (TECH §13), bKash/Nagad onboarding must start **now** (BRS §7 Phase 0), and Google's verification was flagged as an **"untracked M3 blocker"** that "appears on no milestone list" (TECH §14.8) — this calendar is what makes it tracked.

How to use it:

- Every item carries a **Status** field (`not started / in progress / done (+date)`). Update it as you go — this file is the single place these chains are tracked.
- Weeks refer to the build-week table in TECH §11: M2 = weeks 11–16 (public launch), M3 = months 5–7. The milestone tables mix weeks and months; this calendar counts a month as 4 weeks, so **M3 starts at week 17**. If phases compress (BRS §11.3), the deadlines compress with them.
- Everything is done by you, the founder — BRS §11.3 assumes a 1-person operation (+ contractors).
- Portal URLs below were checked live on **2026-12-08**; portals move, so re-check the page if a link dies rather than trusting a saved copy.

---

## Chain A — Meta: business verification → WhatsApp → Bangla templates

Sources: TECH §13 (risk table, row 1) and SRS §8.2 (Limitations, item 2).

### A1 — Meta business verification

- **What it is:** Before your business can use WhatsApp Business Platform properly (embedded signup, real message sending at scale), Meta must verify that the business behind your Business Portfolio is a real registered entity. You submit company documents in the **Security Center** inside [Meta Business Suite](https://business.facebook.com), and Meta reviews them. The how-to is at [Meta Business Help Center — verify your business](https://www.facebook.com/business/help/2058515294227817) (live-verified 2026-12-08).
- **Portal:** Meta Business Suite → Security Center (`business.facebook.com`); official guide at [facebook.com/business/help/2058515294227817](https://www.facebook.com/business/help/2058515294227817).
- **Prerequisites, in order:**
  1. Business registration (BRS Phase 0 BASICS).
  2. Trade license (BRS Phase 0 BASICS) — Meta asks for exactly these kinds of documents.
  3. A Meta Business account / Business Portfolio (`business.facebook.com`).
- **Who acts:** Founder.
- **Lead time:** Start **week 1** — TECH §13 verbatim: "Start Meta business verification week 1."
- **Cost if late:** WhatsApp embedded signup stays blocked → FR-501–503 (WhatsApp capture) and FR-601–603 (dues) are at risk at M2 (weeks 11–16). The documented fallback is the SMS/Messenger abstraction (TECH §13) — the product survives, but the M2 headline feature ships degraded.
- **Target milestone:** **M2** (approved before week 11, when M2 WhatsApp work starts).
- **Status:** not started

### A2 — Bangla message-template drafting + submission

- **What it is:** WhatsApp will not let you message a customer first (or after the 24-hour reply window) unless Meta has approved that exact message copy in advance — these pre-approved messages are called **message templates**. SRS §8.2 verbatim: "template copy (Bangla) must be drafted and submitted early; slippage here blocks FR-502/604." Draft the Bangla copy, submit each template, and track each one separately — **Meta approves each template individually**. Templates are created and submitted for review via the WhatsApp Business Account (WhatsApp Manager) inside [Meta Business Suite](https://business.facebook.com); the official process doc is [Template fundamentals — Meta for Developers](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview) (live-verified 2026-12-08).
- **Portal:** Meta Business Suite → WhatsApp Business Account (WhatsApp Manager), template section; official docs at [developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview).
- **Prerequisites, in order:**
  1. Draft the Bangla copy (no Meta dependency — can start anytime before submission; start by week 8).
  2. A1 Meta business verification **approved** (submission happens through the WhatsApp Business Account, which is gated on the verified business).
  3. Submit each template; log submitted/approved dates in the tracker table below.
- **Who acts:** Founder (writes/contracts the Bangla copy, submits, tracks).
- **Lead time:** Meta-controlled, per template — automated checks are immediate, human review can take days to weeks. Draft by week 8; submit immediately after A1 lands; approvals must be in hand before FR-502/604 ship inside M2.
- **Cost if late:** FR-502 (send templates + replies from the contact page) and FR-604 (payment reminder via WhatsApp Bangla template) are blocked — SRS §8.2 names this slippage explicitly.
- **Target milestone:** **M2** (drafts before M2; approvals before FR-502/604 ship within weeks 11–16).
- **Status:** not started

**Template-submission tracker** — one row per template, because approval is per template:

| Template name | Purpose (plain language) | FR it unblocks | Submitted | Approved |
|---|---|---|---|---|
| *(fill when drafted)* | Contact-page outreach / reply template (Bangla) | FR-502 | | |
| *(fill when drafted)* | Payment reminder (Bangla) | FR-604 | | |
| *(add rows as more templates are needed)* | | | | |

---

## Chain B — Google: OAuth verification → CASA

Source: TECH §14.8 (Limitations, item 8) — verbatim: "Google restricted-scope verification is an untracked M3 blocker. Gmail API uses restricted scopes, which require Google OAuth app verification plus a third-party security assessment (CASA) with multi-week lead time. Meta template approval is tracked (§13); Google's equivalent appears on no milestone list. **Start it before M3, not during it.**"

### B1 — Google OAuth app verification (restricted Gmail scopes)

- **What it is:** Bikri's M3 email sync reads your user's Gmail, which uses Google's **restricted scopes** — the highest-sensitivity tier. Apps requesting restricted scopes must pass **Google's OAuth app verification**: you submit the app for review in Google Cloud Console (Google Auth Platform / OAuth consent screen), prove you own the domain, show a live privacy policy, and Google verifies the app is what it claims. Official process: [OAuth App Verification Help Center](https://support.google.com/cloud/answer/13463073) and [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) (both live-verified 2026-12-08). This chain was on **no milestone list** until this calendar — TECH §14.8 flags it as the untracked M3 blocker.
- **Portal:** Google Cloud Console → Google Auth Platform (OAuth consent screen / verification); official docs at [support.google.com/cloud/answer/13463073](https://support.google.com/cloud/answer/13463073) and [developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
- **Prerequisites, in order:**
  1. Domain owned and verified (Google checks domain ownership via Search Console).
  2. Privacy policy live on the production domain (Google reviews the real URL, not a draft).
  3. App deployed on a production domain — **Google reviews what is live**, so this starts after the M2 public launch, not before it.
- **Who acts:** Founder.
- **Lead time:** Multi-week (TECH §14.8); restricted-scope verification also requires the CASA assessment (B2), which extends the total. Note: restricted-scope apps are subject to **re-verification on a yearly cycle** — this is recurring, not one-shot.
- **Cost if late:** Email sync — **the M3 headline feature** — is blocked, which would repeat the exact trust mistake BRS §11.7 forbids: the Starter tier advertises email sync, and advertising a capability that isn't shipping destroys the brand's trust.
- **Target milestone:** **Started before M3** (start by week 16; TECH §14.8 verbatim: "Start it before M3, not during it").
- **Status:** not started

### B2 — CASA: third-party security assessment

- **What it is:** **CASA** (Cloud App Security Assessment) is the security assessment Google requires for restricted-scope apps, on top of B1. It is a standard checklist-based assessment (built on OWASP ASVS) carried out by a **qualified third-party assessor**, not by Google itself. You pick an authorized lab from the official list, engage them, and they run the assessment against your app. The program and the authorized-lab list live on the [App Defense Alliance site](https://appdefensealliance.dev/casa) (live-verified 2026-12-08).
- **Portal:** [App Defense Alliance — CASA program](https://appdefensealliance.dev/casa); authorized assessor list at [appdefensealliance.dev/casa/casa-assessors](https://appdefensealliance.dev/casa/casa-assessors).
- **Prerequisites, in order:**
  1. B1 in motion (the CASA requirement is triggered by the restricted-scope verification flow).
  2. Engage an assessor from the official authorized-labs list (this engagement **is** the "start" — the multi-week clock runs on assessor availability).
  3. Run the assessment; submit the validation to Google.
- **Who acts:** Founder (engages and pays the assessor).
- **Lead time:** Multi-week (TECH §14.8) — assessor scheduling plus the assessment itself.
- **Cost if late:** Same as B1 — M3 email sync blocked, BRS §11.7 trust rule violated.
- **Target milestone:** **Started before M3** (engage the assessor by week 16; the assessment itself may complete during early M3 — the deadline is on *starting*, per TECH §14.8 verbatim).
- **Status:** not started

**Note — PRD §5 vs TECH §14.8 (read this before treating B1/B2 as a feature pull-forward):** PRD §5 locks Google OAuth (FR-107) as S-tier, "only after M2," while TECH §14.8 says start the Google verification paperwork before M3. **These are compatible, not a conflict: paperwork ≠ feature.** Starting B1/B2 early is exactly what makes it *possible* to ship email sync in M3 — it does not pull FR-107 forward as a live feature, and PRD §5's deferral of FR-107 stands. This calendar starts the paperwork; it does not change the feature schedule.

---

## Chain C — bKash / Nagad merchant onboarding

Source: BRS §7 Phase 0 (weeks 1–6) — verbatim: "BASICS: business registration, trade license, bank account, **bKash/Nagad merchant onboarding (lead time 2–4 weeks — start now)**."

### C — bKash / Nagad merchant accounts

- **What it is:** To accept bKash and Nagad payments inside Bikri (FR-902), the business needs **merchant accounts** with each provider — consumer accounts are not enough. Both providers take an application (trade license, NID, bank account), review it, and set you up; bKash then gives you a merchant portal for tracking transactions. bKash merchant signup: [bkash.com/en/business/merchant](https://www.bkash.com/en/business/merchant), portal at [merchantportal.bkash.com](https://merchantportal.bkash.com). Nagad merchant signup: [nagad.com.bd/en/forms/?form=be-a-merchant](https://nagad.com.bd/en/forms/?form=be-a-merchant) (বাংলা: [nagad.com.bd/bn/forms/?form=be-a-merchant](https://nagad.com.bd/bn/forms/?form=be-a-merchant)) — all live-verified 2026-12-08.
- **Portal:** bKash merchant application at [bkash.com/en/business/merchant](https://www.bkash.com/en/business/merchant) (merchant portal: merchantportal.bkash.com); Nagad "be-a-merchant" form at [nagad.com.bd/en/forms/?form=be-a-merchant](https://nagad.com.bd/en/forms/?form=be-a-merchant).
- **Prerequisites, in order:**
  1. Business registration (BRS Phase 0 BASICS).
  2. Trade license (BRS Phase 0 BASICS) — bKash requires a valid trade license explicitly.
  3. Bank account (BRS Phase 0 BASICS) — settlements land here.
  4. Submit both applications (they are independent — do them in parallel, not sequentially).
- **Who acts:** Founder.
- **Lead time:** 2–4 weeks, "start now" (BRS Phase 0 verbatim) — i.e., inside weeks 1–6, not at M2.
- **Cost if late:** Online payment is not live at M2 for FR-902. The documented fallback is the manual-invoice path (FR-903, TECH §13 "manual invoice fallback") — which is already the only working payment path in the shipped product (P3.15: checkout stubs are `.invalid`, pending invoices + manual mark-paid). The product sells, but every payment is hand-processed until the merchant accounts come through.
- **Target milestone:** **Live by M2** (start by week 7 at the absolute latest; BRS says start now — weeks 1–6).
- **Status:** not started

---

## Week-by-week calendar

Ordered by "must be started by." Weeks follow TECH §11 (M2 = weeks 11–16); M3 = month 5 = week 17 on a 4-week-month reading.

| Start by | Item | Action | Why this deadline |
|---|---|---|---|
| **Week 1** | Foundation (prereqs for A1 + C — BRS Phase 0 BASICS) | Business registration, trade license, bank account | A1 and C both demand these documents; without them nothing downstream can start |
| **Week 1** | A1 Meta business verification | Start verification in Meta Business Suite Security Center | TECH §13 verbatim "week 1"; must be approved before M2 WhatsApp work begins (week 11) |
| **Weeks 1–6** | C bKash/Nagad merchant onboarding | Submit both merchant applications (parallel) | BRS Phase 0 verbatim "start now"; 2–4 week lead → latest start week 7 to be live by week 11 |
| **Weeks 8–10** | A2 Bangla template drafting | Draft the Bangla template copy (see tracker table) | SRS §8.2 "drafted and submitted early"; drafting has no Meta dependency |
| **Week 11** (M2 start) | A2 template submission | Submit every drafted template the moment A1 is approved | Each template is approved individually by Meta; approvals must precede FR-502/604 shipping within weeks 11–16 |
| **Week 15** (recommended) | B1 Google OAuth verification | Submit the app for restricted-scope verification | Prereqs (privacy policy, production domain) come out of the M2 launch; multi-week lead |
| **Week 16** (hard deadline) | B1+B2 Google chain | B1 submitted **and** CASA assessor engaged | TECH §14.8 verbatim: "Start it before M3, not during it" — M3 starts week 17 |

**Two standing rules for this calendar:**

1. **Google chain (B1/B2) does not pull FR-107 forward.** PRD §5 keeps Google OAuth S-tier, only after M2; starting the paperwork before M3 is what makes an M3 email-sync ship possible, nothing more (see the note under Chain B).
2. **Re-verify portal URLs at use.** They were live-checked on 2026-12-08; approval portals move frequently.
