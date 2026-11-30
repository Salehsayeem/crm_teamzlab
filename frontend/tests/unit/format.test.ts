import { describe, expect, it } from "vitest";

import { formatMoney, formatNumber } from "@/lib/format";

describe("formatMoney — lakh/crore cases (03_UI_Spec §2)", () => {
  it.each([
    // [input, en/latin, bn/bengali]
    ["0", "৳0.00", "৳০.০০"],
    ["999.99", "৳999.99", "৳৯৯৯.৯৯"],
    ["1000", "৳1,000.00", "৳১,০০০.০০"],
    ["1250000", "৳12,50,000.00", "৳১২,৫০,০০০.০০"], // lakh
    ["10000000", "৳1,00,00,000.00", "৳১,০০,০০,০০০.০০"], // crore
    ["-1250000", "-৳12,50,000.00", "-৳১২,৫০,০০০.০০"],
    ["123456789", "৳12,34,56,789.00", "৳১২,৩৪,৫৬,৭৮৯.০০"],
    // fractional padding / input variants
    ["12.5", "৳12.50", "৳১২.৫০"],
    ["0.5", "৳0.50", "৳০.৫০"],
    ["1250000.99", "৳12,50,000.99", "৳১২,৫০,০০০.৯৯"],
    ["+3200", "৳3,200.00", "৳৩,২০০.০০"],
    ["  750  ", "৳750.00", "৳৭৫০.০০"],
    // number accepted at the edge
    [1250000, "৳12,50,000.00", "৳১২,৫০,০০০.০০"],
  ] as const)("formatMoney(%p) -> en %p / bn %p", (input, en, bn) => {
    expect(formatMoney(input, { locale: "en" })).toBe(en);
    expect(formatMoney(input, { locale: "bn" })).toBe(bn);
  });

  it("numerals toggle overrides the locale default (FR-105)", () => {
    expect(formatMoney("1250000", { locale: "bn", numerals: "latin" })).toBe(
      "৳12,50,000.00",
    );
    expect(formatMoney(1250000, { locale: "en", numerals: "bengali" })).toBe(
      "৳১২,৫০,০০০.০০",
    );
  });

  it("rejects sub-paisa and non-decimal money", () => {
    expect(() => formatMoney("12.345", { locale: "en" })).toThrow(RangeError);
    expect(() => formatMoney("12,50,000", { locale: "en" })).toThrow(TypeError); // pre-grouped
    expect(() => formatMoney("abc", { locale: "en" })).toThrow(TypeError);
    expect(() => formatMoney(NaN, { locale: "en" })).toThrow(RangeError);
    expect(() => formatMoney(Infinity, { locale: "en" })).toThrow(RangeError);
    expect(() => formatMoney(0.1 + 0.2, { locale: "en" })).toThrow(RangeError);
  });
});

describe("formatNumber — counts keep exact digits, BD grouping", () => {
  it.each([
    ["0", "0", "০"],
    ["999", "999", "৯৯৯"],
    ["1000", "1,000", "১,০০০"],
    ["1250000", "12,50,000", "১২,৫০,০০০"],
    ["10000000", "1,00,00,000", "১,০০,০০,০০০"],
    ["1234567890", "1,23,45,67,890", "১,২৩,৪৫,৬৭,৮৯০"],
    ["-1250000", "-12,50,000", "-১২,৫০,০০০"],
    ["12.5", "12.5", "১২.৫"],
    [987654, "9,87,654", "৯,৮৭,৬৫৪"],
  ] as const)("formatNumber(%p) -> latin %p / bengali %p", (input, latin, bengali) => {
    expect(formatNumber(input, { locale: "en" })).toBe(latin);
    expect(formatNumber(input, { locale: "bn" })).toBe(bengali);
  });
});
