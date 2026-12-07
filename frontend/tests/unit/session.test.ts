import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the client module: connectSession must wire exactly these two seams.
vi.mock("@/lib/api/client", () => ({
  setAuthTokenGetter: vi.fn(),
  setAuthCallbacks: vi.fn(),
  api: {},
}));

import {
  setAuthCallbacks,
  setAuthTokenGetter,
} from "@/lib/api/client";
import {
  connectSession,
  createSessionStore,
  isAuthRoute,
  SESSION_STORAGE_KEY,
  useSessionStore,
} from "@/lib/session";

describe("session store (P3.5)", () => {
  it("starts empty and round-trips setSession / setToken / clear", () => {
    const store = createSessionStore();
    expect(store.getState().token).toBeNull();
    expect(store.getState().user).toBeNull();
    store.getState().setSession({
      token: "tok",
      user: { userId: "u1", workspaceId: "w1", role: "owner" },
    });
    expect(store.getState().token).toBe("tok");
    expect(store.getState().user?.role).toBe("owner");
    store.getState().setToken("tok-2");
    expect(store.getState().token).toBe("tok-2");
    store.getState().clear();
    expect(store.getState().token).toBeNull();
    expect(store.getState().user).toBeNull();
  });

  it("exposes the bikri-session storage key (persist shape like lib/theme.ts)", () => {
    expect(SESSION_STORAGE_KEY).toBe("bikri-session");
  });
});

describe("connectSession wiring (P3.5)", () => {
  beforeEach(() => {
    vi.mocked(setAuthTokenGetter).mockClear();
    vi.mocked(setAuthCallbacks).mockClear();
  });

  it("registers the token getter + refresh callbacks against the singleton", async () => {
    // connectSession closes over the module singleton by design
    const store = useSessionStore;
    store.getState().clear();
    connectSession();
    expect(setAuthTokenGetter).toHaveBeenCalled();
    expect(setAuthCallbacks).toHaveBeenCalled();
    const callbacks = vi.mocked(setAuthCallbacks).mock
      .calls[0][0] as { onToken: (t: string) => void; onUnauthorized: () => void };
    store.getState().setToken("tok-x");
    callbacks.onToken("tok-y");
    expect(store.getState().token).toBe("tok-y");
    callbacks.onUnauthorized();
    expect(store.getState().token).toBeNull();
    expect(store.getState().user).toBeNull();
    // P3.16 review fix I1: connectSession also plugs the queue's workspace
    // source — a new enqueue carries the live session's workspace id.
    const { useOfflineQueueStore } = await import("@/lib/offline-queue");
    store.getState().setSession({
      token: "tok-z",
      user: { userId: "u1", workspaceId: "w-q", role: "owner" },
    });
    const qid = useOfflineQueueStore.getState().enqueue({
      method: "POST",
      path: "/api/v1/messages/send",
      params: { path: {} },
      body: { contact_id: "c1", body: "x" },
    });
    expect(
      useOfflineQueueStore.getState().entries.find((e) => e.id === qid)
        ?.workspaceId,
    ).toBe("w-q");
    useOfflineQueueStore.getState().clear();
  });

  it("isAuthRoute covers the four auth screens only", () => {
    expect(isAuthRoute("/login")).toBe(true);
    expect(isAuthRoute("/signup")).toBe(true);
    expect(isAuthRoute("/verify")).toBe(true);
    expect(isAuthRoute("/forgot-password")).toBe(true);
    expect(isAuthRoute("/app/today")).toBe(false);
    expect(isAuthRoute("/")).toBe(false);
    expect(isAuthRoute("/loginx")).toBe(false);
  });
});

describe("startedAt stamping (P3.6 TTFF)", () => {
  it("stamps on first setSession and keeps the earliest across re-login/logout", () => {
    const store = createSessionStore();
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    store.getState().setSession({
      token: "t1",
      user: { userId: "u", workspaceId: "w", role: "owner" },
    });
    expect(store.getState().startedAt).toBe(1_000);
    now.mockReturnValue(2_000);
    store.getState().setSession({
      token: "t2",
      user: { userId: "u", workspaceId: "w", role: "owner" },
    });
    expect(store.getState().startedAt).toBe(1_000);
    store.getState().clear();
    expect(store.getState().token).toBeNull();
    // Earliest-wins survives clear(): the signup moment anchors TTFF.
    expect(store.getState().startedAt).toBe(1_000);
    now.mockRestore();
  });
});
