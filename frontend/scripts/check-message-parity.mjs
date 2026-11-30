/**
 * CLAUDE.md rule 4: bn.json and en.json must carry identical key sets with
 * non-empty string values. Dependency-free so CI can run it before install.
 *
 * The vitest parity test imports `flatten`/`loadMessages` from here so both
 * gates share one comparison implementation; the file also runs standalone
 * as a CI step (`node scripts/check-message-parity.mjs`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const messagesDir = fileURLToPath(new URL("../messages/", import.meta.url));

/** [dotted.key, value] pairs in encounter order. */
export function flatten(messages, prefix = "") {
  return Object.entries(messages).flatMap(([key, value]) =>
    value !== null && typeof value === "object"
      ? flatten(value, `${prefix}${key}.`)
      : [[`${prefix}${key}`, value]],
  );
}

export function loadMessages(locale) {
  return flatten(
    JSON.parse(readFileSync(`${messagesDir}${locale}.json`, "utf8")),
  );
}

function run() {
  const en = loadMessages("en");
  const bn = loadMessages("bn");
  const enKeys = new Set(en.map(([key]) => key));
  const bnKeys = new Set(bn.map(([key]) => key));
  const problems = [
    ...[...enKeys].filter((key) => !bnKeys.has(key)).map((key) => `missing in bn.json: ${key}`),
    ...[...bnKeys].filter((key) => !enKeys.has(key)).map((key) => `missing in en.json: ${key}`),
    ...[...en, ...bn]
      .filter(([, value]) => typeof value !== "string" || value.trim() === "")
      .map(([key]) => `empty or non-string value: ${key}`),
  ];
  if (problems.length > 0) {
    console.error(`i18n key parity FAILED:\n${problems.join("\n")}`);
    process.exit(1);
  }
  console.log(`i18n key parity OK (${enKeys.size} keys x 2 locales)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run();
}
