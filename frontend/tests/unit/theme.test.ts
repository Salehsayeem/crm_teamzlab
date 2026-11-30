import { beforeEach, describe, expect, it, vi } from "vitest";

// Node env: install a storage stub before the store module is imported, because
// zustand persist resolves createJSONStorage(() => localStorage) at creation.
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

const memory = new MemoryStorage();
vi.stubGlobal("localStorage", memory);

const { createThemeStore, resolveTheme, THEME_STORAGE_KEY } = await import(
  "@/lib/theme"
);

const persisted = (theme: string | null) =>
  JSON.stringify({ state: { theme }, version: 0 });

beforeEach(() => {
  memory.clear();
});

describe("resolveTheme (default follows prefers-color-scheme)", () => {
  it("resolves null choice to light when system is light", () => {
    expect(resolveTheme(null, false)).toBe("light");
  });

  it("resolves null choice to dark when system is dark", () => {
    expect(resolveTheme(null, true)).toBe("dark");
  });

  it("stored choice wins over system preference", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

describe("toggle + persist", () => {
  it("toggles null -> dark -> light -> dark (system light)", () => {
    const store = createThemeStore();
    expect(store.getState().theme).toBeNull();
    store.getState().toggle();
    store.getState().toggle();
    store.getState().toggle();
    expect(store.getState().theme).toBe("dark");
  });

  it("writes the persisted record on each toggle", () => {
    const store = createThemeStore();
    store.getState().toggle();
    store.getState().toggle();
    expect(memory.getItem(THEME_STORAGE_KEY)).toBe(persisted("light"));
    store.getState().toggle();
    expect(memory.getItem(THEME_STORAGE_KEY)).toBe(persisted("dark"));
  });

  it("rehydrates the stored choice in a fresh store (reload simulation)", () => {
    memory.setItem(THEME_STORAGE_KEY, persisted("dark"));
    const store = createThemeStore();
    expect(store.getState().theme).toBe("dark");
    // toggle from a rehydrated dark resolves to light and re-persists
    store.getState().toggle();
    expect(store.getState().theme).toBe("light");
    expect(memory.getItem(THEME_STORAGE_KEY)).toBe(persisted("light"));
  });
});
