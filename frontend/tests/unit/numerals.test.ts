import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Numerals } from "@/lib/format";

// Node env: stub the storages before the store modules are imported (zustand
// persist resolves its storage at creation - same setup as theme.test.ts).
class MemoryStorage {
  private map = new Map<string, string>();
  getItem = (k: string): string | null => this.map.get(k) ?? null;
  setItem = (k: string, v: string): void => {
    this.map.set(k, String(v));
  };
  removeItem = (k: string): void => {
    this.map.delete(k);
  };
  clear = (): void => {
    this.map.clear();
  };
  key = (index: number): string | null =>
    Array.from(this.map.keys())[index] ?? null;
  get length(): number {
    return this.map.size;
  }
}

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

const storage = new MemoryStorage();
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("document", new CookieJar());

const { resolveNumerals, nextNumerals, createNumeralsStore } = await import(
  "@/lib/numerals"
);
const { useLocaleStore } = await import("@/lib/locale");

describe("resolveNumerals (null = follow locale)", () => {
  it.each([
    ["null follows bn", null, "bn", "bengali"],
    ["null follows en", null, "en", "latin"],
    ["stored choice wins", "latin", "bn", "latin"],
    ["stored choice wins", "bengali", "en", "bengali"],
  ] as [string, Numerals | null, "bn" | "en", Numerals][])(
    "%s",
    (_name, stored, locale, expected) => {
      expect(resolveNumerals(stored, locale)).toBe(expected);
    },
  );
});

describe("nextNumerals", () => {
  it.each([
    ["bengali", "latin"],
    ["latin", "bengali"],
  ] as [Numerals, Numerals][])("%j -> %j", (current, expected) => {
    expect(nextNumerals(current)).toBe(expected);
  });
});

describe("numerals store toggle", () => {
  beforeEach(() => {
    // Fresh storage per test: persist rehydrates at store creation, so a
    // leftover write from the previous test would leak in.
    storage.clear();
    useLocaleStore.setState({ locale: "bn" });
  });

  it("toggles from the locale default (bn -> latin first click)", () => {
    const store = createNumeralsStore();
    expect(store.getState().numerals).toBeNull();
    store.getState().toggle(); // bn default -> resolved bengali -> latin
    expect(store.getState().numerals).toBe("latin");
    store.getState().toggle();
    expect(store.getState().numerals).toBe("bengali");
  });

  it("null under en resolves to latin, so the first click lands on bengali", () => {
    useLocaleStore.setState({ locale: "en" });
    const store = createNumeralsStore();
    expect(store.getState().numerals).toBeNull();
    store.getState().toggle(); // en -> resolved latin -> bengali
    expect(store.getState().numerals).toBe("bengali");
    useLocaleStore.setState({ locale: "bn" });
  });
});
