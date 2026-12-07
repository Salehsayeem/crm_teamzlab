import { afterEach, describe, expect, it, vi } from "vitest";

import { purgeApiCache, registerServiceWorker, SW_URL } from "@/lib/sw-register";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("registerServiceWorker — production-only, failure-swallowed", () => {
  it("exposes the sw.js URL", () => {
    expect(SW_URL).toBe("/sw.js");
  });

  it("registers /sw.js in a production build", () => {
    vi.stubEnv("NODE_ENV", "production");
    const register = vi.fn(async () => ({}));
    registerServiceWorker(register);
    expect(register).toHaveBeenCalledWith("/sw.js");
  });

  it.each(["development", "test", ""])("does NOT register when NODE_ENV=%s", (env) => {
    vi.stubEnv("NODE_ENV", env);
    const register = vi.fn(async () => ({}));
    registerServiceWorker(register);
    expect(register).not.toHaveBeenCalled();
  });

  it("swallows register rejection (SW must never break the app)", () => {
    vi.stubEnv("NODE_ENV", "production");
    const register = vi.fn(async () => Promise.reject(new Error("no SW here")));
    expect(() => registerServiceWorker(register)).not.toThrow();
  });

  it("swallows a synchronous register throw", () => {
    vi.stubEnv("NODE_ENV", "production");
    const register = vi.fn(() => {
      throw new Error("sync boom");
    });
    expect(() => registerServiceWorker(register)).not.toThrow();
  });
});

describe("purgeApiCache — tenant/session hygiene (P3.16 brief)", () => {
  it("deletes only bikri-api-* buckets, keeps shell/static caches", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["bikri-api-v1", "bikri-shell-v1", "bikri-static-v1"],
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    await purgeApiCache();
    expect(deleted).toEqual(["bikri-api-v1"]);
  });

  it("is a safe noop without Cache Storage (node/old browsers)", async () => {
    await expect(purgeApiCache()).resolves.toBeUndefined();
  });

  it("session clear + workspace switch purge the API cache", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["bikri-api-v1"],
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    const { createSessionStore } = await import("@/lib/session");
    const store = createSessionStore();
    store.getState().setSession({
      token: "t1",
      user: { userId: "u1", workspaceId: "w1", role: "owner" },
    });
    // Initial login (no prior workspace → w1) also purges: harmless — the
    // bucket is empty at first login.
    await new Promise((r) => setTimeout(r, 0));
    expect(deleted).toEqual(["bikri-api-v1"]);
    // Same workspace → no purge.
    store.getState().setSession({
      token: "t2",
      user: { userId: "u1", workspaceId: "w1", role: "owner" },
    });
    // Workspace switch → purge.
    store.getState().setSession({
      token: "t3",
      user: { userId: "u1", workspaceId: "w2", role: "owner" },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(deleted).toEqual(["bikri-api-v1", "bikri-api-v1"]);
    // Logout → purge.
    store.getState().clear();
    await new Promise((r) => setTimeout(r, 0));
    expect(deleted).toEqual(["bikri-api-v1", "bikri-api-v1", "bikri-api-v1"]);
  });
});
