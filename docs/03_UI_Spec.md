# 03 — UI Spec: Design Tokens & Component States

Exact values. Where this doc and SRS §4 disagree, SRS §4 wins. Motion rules are hard constraints (SRS §4.4) — components import motion **primitives only** (TECH §8), never raw durations.

---

## 1. Color Palette (AA-checked)

All ink-on-surface text pairs below ≥4.5:1 (SRS §4.5). Large UI elements (icons, charts) may use 3:1 pairs.

### Light theme
| Token | Hex | Usage |
|---|---|---|
| `--surface-0` | `#FAFAFA` | Page background |
| `--surface-1` | `#FFFFFF` | Cards, sheets |
| `--surface-2` | `#F4F4F5` | Hover fills, table header, input bg |
| `--border` | `#E4E4E7` | All 1px borders |
| `--ink` | `#18181B` | Primary text (14.7:1 on white) |
| `--ink-muted` | `#52525B` | Secondary text (7.0:1 on white) |
| `--brand` | `#15803D` | Primary actions, links, active nav (white text on fill = 4.55:1) |
| `--brand-hover` | `#166534` | Button hover fill |
| `--brand-soft` | `#DCFCE7` | Brand tinted backgrounds (badges, selection) — text on it: `#14532D` |
| `--danger` | `#DC2626` | Destructive, errors (white on fill 4.5:1; as text on white 4.5:1) |
| `--danger-soft` | `#FEE2E2` | Error backgrounds — text on it `#7F1D1D` |
| `--warn` | `#B45309` | Warning text (4.9:1); icon-only may use `#D97706` |
| `--warn-soft` | `#FEF3C7` | Warning backgrounds — text `#78350F` |
| `--info` | `#1D4ED8` | Info links/badges (6.3:1) |
| `--focus-ring` | `#16A34A` | `:focus-visible` outline, 2px, offset 2px |

### Dark theme (theme = `.dark` on `<html>`; not an inverted palette)
| Token | Hex | Usage |
|---|---|---|
| `--surface-0` | `#09090B` | Page background |
| `--surface-1` | `#18181B` | Cards |
| `--surface-2` | `#27272A` | Hover fills, inputs |
| `--border` | `#3F3F46` | Borders (shadows are OFF in dark — separation via borders) |
| `--ink` | `#FAFAFA` | Primary text (15:1 on zinc-900) |
| `--ink-muted` | `#A1A1AA` | Secondary (6.8:1) |
| `--brand` | `#16A34A` | Fills; white text on fill still 3.0:1 → **fills keep `#15803D`** in dark too; `#16A34A` reserved for accents/charts |
| `--brand-text` | `#4ADE80` | Links/brand text on dark (9.6:1) |
| `--brand-soft` | `#052E16` | Tinted bg — text on it `#86EFAC` |
| `--danger` | `#DC2626` | Fills; danger **text** in dark = `#F87171` (5.5:1) |
| `--warn` | `#FBBF24` | Warning text on dark (10:1) |
| `--info` | `#93C5FD` | Info text on dark |

**Theme rules:** default light; `prefers-color-scheme` + manual toggle persisted per user (Zustand). Semantic tokens only in components — **never raw hex in component code**. Chart palette = brand `#15803D/#16A34A/#4ADE80` + zinc steps; dataviz checks contrast against surface.

## 2. Typography

| Token | Size/Line | Weight | Usage |
|---|---|---|---|
| `text-xs` | 12/16 | 500 | Badges, table meta |
| `text-sm` | 14/20 | 400/500 | Secondary UI, table body |
| `text-base` | 16/24 | 400/500 | Body default |
| `text-lg` | 18/26 | 600 | Card titles |
| `text-xl` | 20/28 | 600 | Page headers (mobile) |
| `text-2xl` | 24/32 | 700 | Screen titles (desktop), dashboard numbers |
| `text-3xl` | 30/36 | 700 | Hero (marketing) |

- Fonts via `next/font`: **Inter** (Latin) + **Noto Sans Bengali** (Bengali); `font-family: Inter, "Noto Sans Bengali", sans-serif`.
- **Bengali leading rule:** when locale = bn, body text line-height **+0.05em minimum** (conjuncts/matras clip at tight leading); never use tight-tracked display styles on Bengali strings.
- **Money formatting:** BD grouping `৳1,23,45,678` (lakh/crore, never western `12,345,678`); numerals toggle (FR-105) switches digits via one util (`formatMoney`/`formatNumber`) — Latin `1234567890` ↔ Bengali `১২৩৪৫৬৭৮৯০`. No component hardcodes digits.
- Minimum body size on mobile: 16px for forms (prevents iOS zoom).

## 3. Spacing, Radius, Elevation, Grid

- **Spacing scale (4px grid):** `4, 8, 12, 16, 24, 32, 48, 64` — only these values.
- **Radius:** `--radius-sm: 8px` (inputs, buttons, kanban cards) · `--radius-md: 12px` (cards, sheets header) · `--radius-lg: 16px` (modals) · `999px` (pills/badges).
- **Borders:** 1px `--border`; focus = 2px `--focus-ring` outline with 2px offset — **never removed** (SRS §4.5).
- **Shadows:** `sm: 0 1px 2px rgb(0 0 0 / 0.05)` · `md: 0 4px 12px rgb(0 0 0 / 0.08)`; dark theme uses none (borders instead).
- **Z-index ladder:** dropdown 1000 · bottom-sheet 1100 · modal 1200 · toast 1300.
- **Breakpoints:** `360` (min supported), `640`, `768`, `1024`, `1280`. Mobile-first CSS.
- **Touch targets:** ≥44×44px for every interactive element incl. Kanban drag handles and timeline action chips (SRS §4.5).

## 4. Motion Tokens (SRS §4.4 — hard rules)

| Token | Value | Applies to |
|---|---|---|
| `--dur-fast` | `150ms` ease-out | Button press, chip toggle, tab switch |
| `--dur-base` | `250ms` cubic-bezier(0.2, 0, 0, 1) | Deal drag snap, page/view transitions, sheet slide |
| `--dur-slow` | `300ms` ease-out | Count-up numbers, toast enter |
| Exit | `150ms` ease-in | All exits (AnimatePresence) |
| Drag ghost | `opacity: 0.95` | Kanban card being dragged |
| Skeletons | appear if fetch >300ms | All data fetches |

- Allowed properties: **transform & opacity only** — no width/height/top/left animations.
- `prefers-reduced-motion: reduce` → all durations become `1ms` globally (primitive layer handles it; components cannot opt out).
- Count-up: dashboard numbers animate value over 300ms; respect reduced motion (jump to final).

## 5. Component States

| Component | States & rules |
|---|---|
| **Button** variants `primary / secondary / danger / ghost` | default · hover (fill shift or `--surface-2` for secondary) · active (scale 0.98, 150ms) · `focus-visible` ring · disabled (`opacity 0.5`, cursor not-allowed) · **loading: label → spinner+"সংরক্ষণ হচ্ছে…", width locked, disabled; async submits only** |
| **Input / Select** | default (`--surface-2` bg) · hover border darken · focus (border→brand, no shadow) · error (danger border + inline `text-xs` message under field, `aria-describedby`) · disabled · read-only |
| **Form rule** | ≤5 visible fields (SRS §4.1); everything else behind "আরও তথ্য" disclosure; errors announced via `aria-live="polite"` |
| **Kanban card** | idle · drag-ghost (0.95 opacity, `md` shadow, rotate 2deg) · column drop-target (brand-soft bg) · optimistic move then settle (250ms) |
| **Table row** | hover `--surface-2` · selected (brand-soft) · bulk bar appears above table on ≥1 selection |
| **Badge** | pill, `text-xs`, soft bg + dark text pairs from §1 only |
| **Toast** | bottom-right desktop / top mobile; success auto-dismiss 4s; **error persists until dismissed**, includes Retry when the action is retryable |
| **Skeleton** | shape-matched to loaded layout (cards/circles), pulse 1.5s, no text |
| **Modal / Bottom-sheet** | desktop: centered modal; **mobile: bottom sheet** with drag-to-dismiss; focus trapped; Esc/backdrop closes (destructive modals: backdrop click does NOT close) |
| **Empty state** | illustration-lite (icon + teaching copy FR-1003) + exactly one primary action |
| **Tabs** | underline indicator slides 150ms; keyboard arrow navigation |

## 6. Accessibility Gates (CI + manual)

- axe-core clean on all app routes; contrast pairs only from §1 tables.
- Full keyboard path for: nav, kanban (arrow-key move mode), forms, sheets; focus order matches visual order; no keyboard traps.
- Touch targets ≥44px (§3); form inputs 16px on mobile.
- bn screen-reader pass pre-launch with documented partial-coverage acceptance (SRS §8.10).

## 7. App Shell Geometry (annex; fills gaps only — never overrides §1–§6. Detail: docs/design/ui-direction.md §3)

- Desktop ≥1024px: left rail 268px expanded / 76px icon-collapsed; sticky header 72px (search, locale switcher, theme toggle, bell, avatar).
- Mobile <768px: header 64px (reference measured 67px, snapped to grid); bottom tab bar (02_AppFlow §6); modals become bottom sheets; touch targets stay ≥44px per §3.
- Active nav item: `--brand-soft` pill with the §1 text pair for that theme (`#14532D` light / `#86EFAC` dark).
- Content area: 24px gutters, 24px grid gaps (spacing scale, §3).
