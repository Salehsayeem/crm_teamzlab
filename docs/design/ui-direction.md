# UI Direction — Bikri CRM

**Version:** v1.0 FINAL · **Date:** 2026-11-29 · **Supersedes:** the same-day draft (token mapping + rulings only)
**Owner decision:** Approach A — locked Bikri identity; TailwindAdmin contributes structure and anatomy only.
**Reference:** TailwindAdmin reverse-engineering at `G:\Practices\clone site as json\website-analysis`. Fully reviewed for this version: `design-tokens.json` (52-color palette, both themes), `component-library.json` (5 global + 33 shared + 14 page-specific components), `interaction-inventory.json` (30 interactions: 11 observed, 2 partial, 17 untested), `asset-manifest.json` (153 assets, 12 lazy route chunks), `page-inventory.json` (12 pages, 162 Pro-gated labels), and 9 screenshots (dashboard dark+light, tables, form, tickets, notes, Add-Note dialog, login, mobile homepage).
**Precedence:** [03_UI_Spec.md](../03_UI_Spec.md) tokens and motion rules always win. This file governs shell geometry, the reference-to-Bikri mapping, interaction contracts, rulings, and the do-not list. Keep this file and code in sync in the same change (playbook §5).

---

## 1. Direction statement

Bikri keeps its locked identity: brand green `#15803D`, Inter + Noto Sans Bengali, radius 8/12/16, light default, zinc surfaces, motion primitives. From the TailwindAdmin reference we adopt **structure only**: shell metrics, flat-card component shapes, tinted tile and badge patterns, the class-based dark strategy, and screen rhythms. Nothing visual in the reference overrides a locked token; where 03_UI_Spec is silent, this file fills the gap with the reference's measured values, or with an explicit design decision recorded under Rulings (§10).

## 2. Token architecture and mapping

**Layers (binding, per design-system practice):** primitive (raw ramps: zinc scale, green ramp) → semantic (the 03_UI_Spec §1 names: `--surface-*`, `--ink*`, `--brand*`, `--danger*`, `--warn*`, `--info`, `--focus-ring`) → component tokens only where a component needs a derived value (e.g. chart series, kanban drop-target). Components reference **semantic tokens only**; raw hex in component code is forbidden. This is exactly the shadcn CSS-custom-property convention the locked stack already uses, so the layering costs nothing extra.

### Reference value → Bikri disposition

| # | Reference (measured) | Bikri token | Disposition |
|---|---|---|---|
| T1 | primary `#5D87FF` | `--brand #15803D`, accents `#16A34A/#4ADE80` | reject — identity stays green, AA pairs verified in 03_UI_Spec §1 |
| T2 | secondary `#49BEFF` | none | reject |
| T3 | success `#13DEB9` | `--brand` doubles as success | adapt — R-D6 |
| T4 | warning `#F6B51E` | `--warn #B45309` text / `--warn-soft #FEF3C7` bg | adapt |
| T5 | error `#EF4444` | `--danger #DC2626` / `--danger-soft #FEE2E2` | adapt |
| T6 | info `#8754EC` (purple) | `--info #1D4ED8` | reject color, keep role |
| T7 | card `#FFFFFF` / `#1C2536` | `--surface-1 #FFFFFF / #18181B` | reject — zinc scale stays |
| T8 | page bg `#FFFFFF` / `#1C2536` | `--surface-0 #FAFAFA / #09090B` | reject |
| T9 | border `#DFE5EF` / `#333F55` | `--border #E4E4E7 / #3F3F46` | reject |
| T10 | muted `rgba(90,106,133,.75)` / `#7C8FAC` | `--ink-muted #52525B / #A1A1AA` | reject |
| T11 | `--radius: 10px` | `--radius-sm/md/lg = 8/12/16`, pills `999px` | reject — locked scale |
| T12 | DM Sans variable (declared Plus Jakarta Sans was unused) | Inter + Noto Sans Bengali | reject Latin face — R-D1; declare only fonts actually loaded |
| T13 | flat shadows (none anywhere) | spec allows sm/md in light, none in dark | adapt — border-first separation, shadows only where spec lists them |
| T14 | controls 40px tall (buttons and inputs both measured 40px) | 44px minimum | reject — SRS §4.5 touch-target floor wins (R-D5) |
| T15 | cards p-6 (24px), grid gap-6 (24px) | 24px, already in 03_UI_Spec §3 scale | adopt |
| T16 | stat tiles: 10–20% semantic tints | `*-soft` pairs from §1 only | adopt pattern |
| T17 | active nav = tinted rounded pill (8px radius, 220×41 items measured) | `--brand-soft` pill + text pair from §1, item height 44px | adopt pattern, height per R-D5 |
| T18 | status badges: soft tinted bg + dark text (Closed/Pending/Open chips verified in tickets screenshot) | Badge row in 03_UI_Spec §5 (pairs from §1 only) | adopt pattern |
| T19 | @iconify/react with **runtime-fetched icon sets** (tabler, solar + 7 more sets fetched on demand) | lucide-react via shadcn default, bundled locally | reject — R-D2; runtime icon fetch breaks offline (see §9/D2 note) |
| T20 | ApexCharts, tooltip `rgba(30,30,30,.8)` r5 | Recharts 2.x; tooltip = `--surface-1`, 1px `--border`, radius 8 | reject library, adopt composition — R-D4 |
| T21 | dark by default | light default, `.dark` class toggle persisted | reject |
| T22 | Radix data-state animations, durations unmeasured | motion primitives per 03_UI_Spec §4 only | reject — R-D3 |

## 3. Shell geometry (fills gaps; 03_UI_Spec was silent here)

**Desktop ≥1024px (lg)**
- Left rail 268px expanded, 76px icon-only collapsed, sticky. Section labels `text-xs` uppercase `--ink-muted`. Active item = `--brand-soft` pill (T17). Nav items 44px tall, child indent one 16px step.
- Header 72px sticky (measured 72): global search with inline 320px results dropdown (measured 320×290, scrollable), locale switcher (bn/en), theme toggle, notifications bell (from M2), avatar menu.
- Content fluid with 24px gutters and 24px grid gaps. Page header row: title + breadcrumb (reference banner pattern, simplified — no illustration).

**Mobile <768px**
- Compact header 64px (reference measured 67px on a 375px viewport; snapped to the 4px grid): logo, page title, avatar.
- Bottom tab bar per 02_AppFlow §6: Today, Pipeline, Contacts, Inbox, More; every target ≥44×44px.
- Modals become bottom sheets with drag-to-dismiss (03_UI_Spec §5).

**Tablet 768–1023px**
- Mobile pattern: bottom tabs, no rail (R-D8). Measured reference behavior to reuse: the KPI/stat-card row becomes horizontally scrollable when cards overflow.

**Both:** nav items are the seven 02_AppFlow §6 entries, role-filtered; one shared permission-denied panel. The reference has **no bottom-tab pattern** — that comes from 02_AppFlow §6 and is ours to build.

## 4. Component disposition (complete inventory: 5 global + 33 shared + 14 page-specific)

**Adopt pattern (build with Bikri tokens/states):**

| Reference component (measured) | Bikri use | Screen (06_Plan) |
|---|---|---|
| Sidebar nav item + group accordion | role-aware nav, collapsible groups | P3.7 |
| Header + dropdown menus (Radix, 200×213 profile) | locale, theme, avatar, notifications | P3.7 |
| Breadcrumb + page banner | simplified page header row | P3.7+ |
| Search box + 320px results dropdown | global contact search | P3.7 |
| Stat tile (icon + label + number) | 4 KPI tiles | P3.11 |
| Stat chips row (tickets: Total/Pending/Open/Closed) | dues aging chips | P3.12 |
| Data table: sort-arrow headers (8px 16px w600 buttons), hover/striped/checkbox variants, 16px checkboxes | contacts list, dues tables, audit | P3.8, P3.12, P3.14 |
| Row actions: circular tinted edit/delete icon buttons | row-level actions (44px targets) | P3.8, P3.9 |
| Pagination with disabled state, page-count, rows-per-page | all list tables | P3.8+ |
| Timeline (dot + label rows; transactions pattern) | contact 360, dues statement | P3.8, P3.12 |
| Dialog 512px with title + helper text (Add Note measured 512×324) | quick task, lost-reason, won-confirm | P3.9, P3.10 |
| Boxed BlankLayout auth (centered card, labeled fields, full-width CTA, switch link below) | signup, verify, login, forgot | P3.5 |
| Welcome banner card | Today header, compact, no stock illustration | P3.10 |
| Notification list item (45px avatar, 320px panel, max-height scroll, See-All footer) | in-app notification center (02_AppFlow §5 degrade path, M2) | P3.13 |
| Alerts component | inline banners: offline, degrade notices | P3.7, P3.16 |
| Input group with prefix icon + Copy button | phone/payment-ref copy affordance | P3.8, P3.12 |
| Date/time picker triggers | payment date, due dates (see R-D9) | P3.12 |
| File input | receipt upload (MIME/cap per 04_TRD §4) | P3.12 |
| Checkbox / radio / switch with disabled states | settings, filters, bulk select | P3.8+ |
| Donut breakdown, bars+line combo, area sparkline compositions | funnel, dashboard, dues trend (Recharts) | P3.11, P3.12 |
| 404 page state | error route, teaching copy | P3.17 |
| Avatar (measured 32/35/40/45/50/73 instances) | standardized 32px list / 40px header, initials fallback (R-D10) | all |

**Adapt:** notes two-panel list+editor layout → Inbox thread reading pane (P3.13). Note color-dot picker → saved-view/tag accents, but **only §1 soft pairs** — the reference's free-form colors are rejected.

**Reject (with reason):** SimpleBar (native `overflow` + `scrollbar-gutter` instead), social auth buttons (no social login in v1; FR-107 deferred), semantic-colored decorative inputs (color signals state only per 03_UI_Spec Input states), Pro-chip placeholder items, footer credit line, code block, embedded iframe, blog cards, comment items, danger-filled "Close" button in dialogs (cancel is secondary/ghost — semantics must not fake destructiveness), custom AccentColors outside §1.

**Contributes nothing upstream:** Kanban board (Pro-gated) — P3.9 is built from 03_UI_Spec §5 kanban states only.

## 5. Interaction contracts (from the 30 tested interactions)

**Observed and adopted (translated to Bikri):**
1. Theme toggle flips `.light/.dark` and persists — Bikri persists per user via Zustand (R-D7), not a bare localStorage key.
2. Dropdowns/popovers: notifications 320×470 panel, profile 200×213, Radix semantics with `data-state` — delivered by shadcn primitives as-is.
3. Search-as-you-type inline dropdown (320×290, scrolled) — debounce per TanStack Query defaults; empty and error states required.
4. Sidebar accordion groups — expand/collapse with correct `aria-expanded`.
5. Select drives chart re-render (year select → chart) — filter state → TanStack Query refetch, skeleton while fetching.
6. Mobile drawer with full-screen overlay — shadcn Sheet; focus trapped, Esc closes.
7. Dialog open/close with focus trap (Add Note pattern incl. helper text and X dismiss).

**Untested upstream — Bikri must test regardless (e2e list):** table row actions, pagination, form select/date/copy/checkbox/switch, ticket create, note save/delete, notification See-All, auth links. These map onto P4.x gates.

**Test-method note:** Radix popovers ignore synthetic clicks; Playwright must use real pointer events. Recorded so e2e flakiness is not misdiagnosed later.

## 6. Asset and chunking rules

- **Fonts:** declare only loaded fonts via `next/font` (Inter + Noto Sans Bengali). The reference shipped an unused Google-Fonts link — do-not item.
- **Icons:** lucide-react bundled locally. The reference fetched 7+ icon sets from the network at runtime, which fails offline — a direct conflict with our PWA offline requirement (TECH §8).
- **Chunking:** the reference lazy-loads per-route chunks (12 mapped). Next.js App Router does this automatically; nothing to build, but the 04_TRD §5 route-JS budget (≤200KB gz) applies per route.
- **Images:** no external avatar/photo dependencies in the shell; initials fallback (R-D10). Illustration-lite empty states use one inline SVG set, no network fetches.

## 7. Screen checklist and verification protocol

Every route in 02_AppFlow §2 ships all four states (loading skeleton >300ms, empty teaching copy, error toast/inline, permission-denied panel) in bn and en, verified in a real browser in light and dark at 1440px, 768px and 390px, screenshot reviewed before commit (playbook §5). The authoritative per-route checklist is 06_Plan Phase 3 (P3.5–P3.17); this file does not duplicate it.

## 8. Accessibility floor (binding; 03_UI_Spec §6 + SRS §4.5)

- AA contrast in both languages, pairs only from 03_UI_Spec §1 tables (reference brand blue fails AA for white text at ~3.3:1 — another reason T1 is rejected).
- Touch targets ≥44px; form inputs 16px on mobile.
- Focus ring 2px `--focus-ring`, offset 2px, never removed; full keyboard paths for nav, kanban arrow-move, forms, sheets.
- `prefers-reduced-motion` honored globally via primitives; axe clean on all routes.

## 9. Do-not list (anti-patterns measured in the reference)

1. No dead placeholder links advertising unbuilt features — upstream had 162 Pro links (BRS §11.7, TECH §14.9 trust rule).
2. No declared-but-unused fonts, no undeclared CSS variables — upstream shipped an unused Plus Jakarta Sans link and an undefined `var(--link)`.
3. No silent no-op validation on auth forms — upstream login empty-submit did nothing; Bikri forms validate via react-hook-form + zod with inline errors.
4. No sidebar/header control that does nothing at desktop width — the upstream collapse toggle was a no-op at 1440px; Bikri's rail collapse must work or not exist.
5. Theme persistence per 03_UI_Spec: `.dark` class + Zustand per user, not a bare localStorage key.
6. No runtime network fetches for icons — offline requirement (TECH §8) makes local bundles mandatory.
7. No third-party iframe embeds inside app screens.
8. No danger-styled cancel buttons; destructive styling only for destructive actions.
9. No accent colors outside the §1 soft pairs (the notes color-dot lesson).
10. No raw Framer Motion or hardcoded durations — motion goes through `components/motion/` primitives only.

## 10. Design rulings (playbook §8 format)

| Ruling | Decision | Cost if wrong |
|---|---|---|
| R-D1 | Bengali text always renders in Noto Sans Bengali regardless of Latin face; stack stays `Inter, "Noto Sans Bengali", sans-serif` | bn UI clips conjuncts/matras at tight leading; unreadable UI in the core market |
| R-D2 | Icons = lucide-react, bundled. @iconify/react would add a dependency AND fetch icon sets at runtime (upstream behavior), breaking offline | dependency drift; offline PWA shows empty glyphs |
| R-D3 | Motion values come from 03_UI_Spec §4 tokens only; reference durations were never measured | off-spec motion breaks the reduced-motion guarantee (SRS §4.4) |
| R-D4 | Charts stay Recharts 2.x (locked); we copy chart composition, not the library | major/minor drift vs 04_TRD §1 |
| R-D5 | Reference geometry adopted only where 03_UI_Spec is silent; interactive elements stay 44px, not the reference's measured 40px | touch-target a11y failures on mobile; SRS §4.5 violation |
| R-D6 | Brand green doubles as the success color in v1; no separate success token; danger/warn/info keep dedicated tokens | palette bloat; badge pairs escape the verified §1 set |
| R-D7 | Theme = `.dark` class + Zustand persistence per 03_UI_Spec, not a localStorage-only key | theme flicker; cross-user bleed on shared devices |
| R-D8 | Shell metrics: rail 268/76, desktop header 72, mobile header 64 (reference measured 67, snapped to grid); rail ≥1024px, bottom tabs below; tablet uses the mobile pattern | implementers invent divergent shell metrics per screen |
| R-D9 | shadcn subcomponents may pull their documented peer deps (e.g. calendar → react-day-picker); each such addition gets a 04_TRD §1 line in the same commit (hard rule 3) | undeclared dependency drift; CI audit surprise |
| R-D10 | Avatars default to initials on brand-soft; no external avatar images in the shell (privacy, offline, no asset pipeline in v1) | broken images offline; leaked third-party requests |

## 11. Later re-skin path

Every visual value routes through CSS custom properties and the shadcn theme. Moving to Approach C (DM Sans Latin face, reference neutrals) is a founder-approved 03_UI_Spec amendment plus a token-file change; no component rewrites. Raw hex in components is already forbidden, which is what keeps this cheap.
