#!/usr/bin/env node
/**
 * P4.7 gate scans — dependency-free (node stdlib only), CI-runnable pre-install
 * (same bar as check-message-parity.mjs). Two scans, both must be green:
 *
 * Scan A (I3 — SRS NFR-07 "no untranslated string in either language"):
 *   finds Bengali literals and literal JSX text outside the messages catalogs
 *   over every .tsx file under frontend/app and frontend/components. Every
 *   rendered string must resolve from the i18n catalogs; findings here are
 *   untranslated-string defects.
 *
 * Scan B (R4 — 03_UI_Spec §4 "allowed properties: transform & opacity only —
 *   no width/height/top/left animations"): every CSS transition/animation
 *   declaration (globals.css) and every `transition-[…]`/`transition-all`/
 *   `animate-*` utility in tsx must animate only transform/opacity. Layout
 *   properties = hard failure; non-layout non-compositor props (colors,
 *   shadows) are inventoried as WARN lines for the report (they are the
 *   §1 hover treatment, not layout animation — flagged for the controller,
 *   not silently waived).
 *
 * Exit 0 = green; exit 1 = at least one FAIL (or uncurated JSX text finding).
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIRS = ["app", "components"];

/* -------------------------------------------------------------- collect */

function walk(dir, exts, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue; // vendor + generated-output CSS (node_modules, .next) is out of gate scope — the gate reads SOURCE
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

/** Strip // and /* *​/ comments (URL "//" inside string literals is the known
 * blind spot; this is a flag-only scan — the curation pass covers it). */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

let fails = 0;
const fails_ = (msg) => {
  console.error(`FAIL: ${msg}`);
  fails += 1;
};

/* --------------------------------------------------- scan A: i18n (I3) */

// Bengali-script literals outside the catalogs have no sanctioned use in
// rendered components (comments are stripped above; catalogs are not scanned).
const BENGALI = /[ঀ-৿]/;

const tsxFiles = DIRS.flatMap((d) => walk(join(ROOT, d), [".tsx"]));
let bnHits = 0;
const jsxHits = [];

for (const file of tsxFiles) {
  const src = stripComments(readFileSync(file, "utf-8"));
  const rel = file.replaceAll("\\", "/").slice(ROOT.length + 1);
  const lines = src.split("\n");
  lines.forEach((line, i) => {
    if (BENGALI.test(line)) {
      fails_(`${rel}:${i + 1} Bengali literal outside messages/*.json: ${line.trim().slice(0, 80)}`);
      bnHits += 1;
    }
    // Literal JSX text: a text node between a tag close and its closing tag
    // (`>text</`) with latin letters and no expression container. The `</`
    // requirement excludes arrow functions (`=> …`) and generic types
    // (`Promise<Contact>`), which are code, not rendered text.
    for (const m of line.matchAll(/>\s*([^<>{}]*[A-Za-z]{3}[^<>{}]*?)\s*<\s*\//g)) {
      jsxHits.push(`${rel}:${i + 1} JSX literal text: "${m[1].trim().slice(0, 80)}"`);
    }
  });
}

console.log(`Scan A (i18n hardcoded strings): ${tsxFiles.length} .tsx files, ${bnHits} Bengali-literal FAILs, ${jsxHits.length} JSX-literal-text findings (uncurated = FAIL)`);
for (const h of jsxHits) fails_(h);

/* ------------------------------------------------- scan B: motion (R4) */

// Properties the §4 authority forbids animating (layout thrash).
const LAYOUT_PROPS =
  /\b(width|height|min-width|min-height|max-width|max-height|top|left|right|bottom|inset|margin[\w-]*|padding[\w-]*|flex[\w-]*|grid[\w-]*|gap|font-size|line-height|letter-spacing|border-width|position)\b/;
// Compositor-safe §4 allowlist.
const TOKEN_PROPS = ["transform", "opacity"];
// Known Tailwind animate-* utilities and the properties their keyframes touch
// (tailwindcss v4 animate-spin/pulse/bounce/ping = transform/opacity only).
const TAILWIND_ANIMATE_OK = {
  "animate-spin": "transform (rotate 360)",
  "animate-pulse": "opacity (0.5↔1)",
  "animate-bounce": "transform (translateY)",
  "animate-ping": "transform:scale + opacity",
};

function checkDecl(where, decl) {
  const m = decl.match(/(transition|animation)[\w-]*\s*:\s*([^;]+)/);
  if (!m) return;
  const [, prop, value] = m;
  const v = value.toLowerCase();
  if (v.includes("none")) return;
  if (LAYOUT_PROPS.test(v)) {
    fails_(`${where}: ${prop} animates a LAYOUT property: ${value.trim().slice(0, 100)}`);
  } else if (!TOKEN_PROPS.some((p) => v.includes(p))) {
    // Non-layout, non-compositor (colors/shadows): inventoried, not waived.
    console.log(`WARN: ${where}: ${prop} on non-token property set: ${value.trim().slice(0, 100)}`);
    warnCount += 1;
  }
}

const cssFiles = walk(ROOT, [".css"]);
let cssDecls = 0;
let warnCount = 0;
for (const file of cssFiles) {
  const src = stripComments(readFileSync(file, "utf-8"));
  const rel = file.replaceAll("\\", "/").slice(ROOT.length + 1);
  for (const m of src.matchAll(/(?:transition|animation)[\w-]*\s*:[^;{}]+[;]/g)) {
    cssDecls += 1;
    checkDecl(rel, m[0]);
  }
  // @keyframes bodies: every animated property must be transform/opacity.
  for (const kf of src.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)) {
    const body = kf[2];
    for (const line of body.split("\n")) {
      const prop = line.match(/([\w-]+)\s*:/);
      if (prop && !["from", "to", "transform", "opacity"].includes(prop[1])) {
        fails_(`${rel}: @keyframes ${kf[1]} animates non-token property "${prop[1]}"`);
      }
    }
  }
}

const animateHits = {};
const transitionColors = new Set();
for (const file of tsxFiles) {
  const src = stripComments(readFileSync(file, "utf-8"));
  const rel = file.replaceAll("\\", "/").slice(ROOT.length + 1);
  for (const m of src.matchAll(/transition-\[([^\]]+)\]/g)) {
    if (LAYOUT_PROPS.test(m[1])) fails_(`${rel}: transition-[${m[1]}] animates a LAYOUT property`);
  }
  // transition-all: unbounded set, may include layout properties — FAIL.
  if (/\btransition-all\b/.test(src)) {
    fails_(`${rel}: transition-all (unbounded property set — §4 requires explicit token props)`);
  }
  // Tailwind's color-transition utility set (§1 hover treatment, not layout
  // animation): inventoried for the report, flagged for the controller.
  if (/\btransition-colors\b/.test(src)) transitionColors.add(rel);
  for (const m of src.matchAll(/\banimate-([\w-]+)/g)) {
    const cls = `animate-${m[1]}`;
    if (cls === "animate-none") continue;
    if (!TAILWIND_ANIMATE_OK[cls]) fails_(`${rel}: animate-${m[1]} is not a known transform/opacity-only Tailwind utility`);
    animateHits[cls] = (animateHits[cls] ?? 0) + 1;
  }
}

const inventory = Object.entries(animateHits).map(([k, v]) => `${k}×${v} (${TAILWIND_ANIMATE_OK[k]})`).join(", ") || "none";
console.log(`Scan B (motion properties): ${cssFiles.length} css files / ${cssDecls} css motion declarations over ${tsxFiles.length} tsx; ${warnCount} non-token-transition WARN lines above; animate-* inventory: ${inventory}; transition-colors files: ${transitionColors.size} (WARN inventory, report-filed)`);

if (fails > 0) {
  console.error(`gate-scan: ${fails} FAIL(s)`);
  process.exit(1);
}
console.log("gate-scan: OK");
