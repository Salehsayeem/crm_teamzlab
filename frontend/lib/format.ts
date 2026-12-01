/**
 * Money & number formatting per docs/03_UI_Spec.md §2: Indian/BD lakh-crore
 * grouping (1,00,00,000 — never 10,000,000) and the FR-105 numerals toggle
 * (Latin 0-9 ↔ Bengali ০-৯) through these utils only — no component hardcodes
 * digits.
 *
 * Grouping and digit mapping are hand-rolled (not Intl) so output is
 * deterministic across Node/browser ICU builds and table-testable.
 */

export type Locale = "bn" | "en";
export type Numerals = "bengali" | "latin";

/**
 * Decimal-safe money input. API money is NUMERIC serialized as a string —
 * pass that string through untouched. `number` is accepted only at the edge
 * (raw UI input / literal in code) and is still validated digit-wise; never
 * pass a float that has already been computed on (0.1 + 0.2 style drift is
 * rejected, not repaired).
 */
export type NumericInput = string | number;

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
/** BDT symbol, fixed for both locales (03_UI_Spec §2 money example). */
const CURRENCY_SYMBOL = "৳";
/** Taka has paisa — money carries exactly two fraction digits. */
const MONEY_FRACTION_DIGITS = 2;

const NUMERIC_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/** bd-grouping for counts/money (03_UI_Spec §2): last 3 digits, then pairs. */
export function formatNumber(
  value: NumericInput,
  opts: { locale: Locale; numerals?: Numerals },
): string {
  const { sign, intDigits, fracDigits } = parse(value, "formatNumber");
  const grouped = groupIndian(intDigits);
  const plain = `${sign}${fracDigits ? `${grouped}.${fracDigits}` : grouped}`;
  return transliterate(plain, opts.numerals ?? defaultNumerals(opts.locale));
}

/**
 * Money: `৳` + 2-decimal amount, e.g. ৳12,50,000.00 · ১২,৫০,০০.০০-style
 * Bengali digits when numerals = "bengali". Negative renders as -৳1,234.50.
 * Inputs with more than two fraction digits throw (sub-paisa money is not
 * valid input — fail loud instead of silently rounding).
 */
export function formatMoney(
  amount: NumericInput,
  opts: { locale: Locale; numerals?: Numerals },
): string {
  const { sign, intDigits, fracDigits } = parse(amount, "formatMoney");
  if (fracDigits.length > MONEY_FRACTION_DIGITS) {
    throw new RangeError(
      `formatMoney: more than ${MONEY_FRACTION_DIGITS} fraction digits in "${amount}"`,
    );
  }
  const fixed =
    fracDigits.padEnd(MONEY_FRACTION_DIGITS, "0") || "0".repeat(MONEY_FRACTION_DIGITS);
  const grouped = groupIndian(intDigits);
  const body = transliterate(
    `${grouped}.${fixed}`,
    opts.numerals ?? defaultNumerals(opts.locale),
  );
  return `${sign}${CURRENCY_SYMBOL}${body}`;
}

/**
 * Date-time rendering (P3.8 contact/timeline timestamps). Intl-based like the
 * shell header's date rendering — dates are not money, so the numerals toggle
 * does not apply (P3.3 contract: formatMoney/formatNumber own digits; dates
 * follow the locale).
 */
export function formatDateTime(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === "bn" ? "bn-BD" : "en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function parse(value: NumericInput, fn: string): {
  sign: string;
  intDigits: string;
  fracDigits: string;
} {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${fn}: non-finite number ${value}`);
    }
    text = String(value);
  } else {
    text = value.trim();
  }
  const m = NUMERIC_RE.exec(text);
  if (!m) {
    throw new TypeError(`${fn}: not a plain decimal number: "${value}"`);
  }
  const [, sign, rawInt, rawFrac = ""] = m;
  const intDigits = rawInt.replace(/^0+(?=\d)/, "");
  return { sign: sign === "-" ? "-" : "", intDigits, fracDigits: rawFrac };
}

/** 1234567 -> 12,34,567 (last group of 3, preceding groups of 2). */
function groupIndian(intDigits: string): string {
  if (intDigits.length <= 3) return intDigits;
  const head = intDigits.slice(0, -3);
  const tail = intDigits.slice(-3);
  const groups: string[] = [];
  let end = head.length;
  for (; end > 2; end -= 2) groups.unshift(head.slice(end - 2, end));
  if (end > 0) groups.unshift(head.slice(0, end));
  groups.push(tail);
  return groups.join(",");
}

function transliterate(text: string, numerals: Numerals): string {
  if (numerals === "latin") return text;
  return text.replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
}

function defaultNumerals(locale: Locale): Numerals {
  return locale === "bn" ? "bengali" : "latin";
}
