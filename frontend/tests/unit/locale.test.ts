import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LOCALE_COOKIE_KEY,
  defaultLocale,
  localeFromPersistCookie,
  resolveLocale,
} from "@/i18n/config";

describe("resolveLocale (cookie value is client input)", () => {
  it.each([
    ["valid allowlist entry", "en", "en"],
    ["valid allowlist entry", "bn", "bn"],
    ["unknown locale", "fr", "bn"],
    ["empty string", "", "bn"],
  ])("%s %j -> %j", (_name, requested, expected) => {
    expect(resolveLocale(requested)).toBe(expected);
  });

  it.each([
    ["missing cookie", undefined, "bn"],
    ["null", null, "bn"],
  ])("%s -> default %j", (_name, requested, expected) => {
    expect(resolveLocale(requested)).toBe(expected);
  });
  expect(defaultLocale).toBe("bn"); // PRD audience (FR-105)
});

describe("localeFromPersistCookie", () => {
  it.each([
    [
      "zustand persist envelope",
      '{"state":{"locale":"en"},"version":0}',
      "en",
    ],
    ["malformed JSON", "not json", "bn"],
    ["non-allowlisted locale", '{"state":{"locale":"fr"}}', "bn"],
    ["missing cookie", undefined, "bn"],
  ])("%s -> %j", (_name, raw, expected) => {
    expect(localeFromPersistCookie(raw)).toBe(expected);
  });
});

// Integration: the real write path (zustand persist -> cookieStorage) must
// produce a cookie the server-side reader (localeFromPersistCookie) accepts.
class CookieJar {
  private jar = new Map<string, string>();
  get cookie(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  set cookie(value: string) {
    const [pair] = value.split(";");
    const [key, val] = pair.split("=");
    this.jar.set(key.trim(), val);
  }
}

describe("locale store writes what the server reads", () => {
  beforeEach(() => {
    vi.stubGlobal("document", new CookieJar());
  });

  it("setLocale persists the persist envelope to the cookie", async () => {
    const { createLocaleStore } = await import("@/lib/locale");
    const store = createLocaleStore();
    store.getState().setLocale("en");
    const raw = (document as unknown as CookieJar).cookie
      .split("; ")
      .find((c) => c.startsWith(`${LOCALE_COOKIE_KEY}=`));
    expect(raw).toBeDefined();
    expect(localeFromPersistCookie(decodeURIComponent(raw!.split("=")[1]))).toBe(
      "en",
    );
  });
});
