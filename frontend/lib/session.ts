import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { setAuthCallbacks, setAuthTokenGetter } from "@/lib/api/client";
import { setQueueWorkspaceSource } from "@/lib/offline-queue";
import { purgeApiCache } from "@/lib/sw-register";

export type SessionUser = {
  userId: string;
  workspaceId: string;
  role: string;
};

type SessionState = {
  /** Access token (JWT); the refresh token stays in an httpOnly cookie. */
  token: string | null;
  user: SessionUser | null;
  /** Epoch ms of the first session on this browser — TTFF start (P3.6). */
  startedAt: number | null;
  setSession: (session: { token: string; user: SessionUser }) => void;
  /** Rotate the access token after a successful silent refresh. */
  setToken: (token: string) => void;
  clear: () => void;
};

export const SESSION_STORAGE_KEY = "bikri-session";

/** Fresh store factory so tests (and future shells) can build isolated instances. */
export const createSessionStore = () =>
  create<SessionState>()(
    persist(
      (set) => ({
        token: null,
        user: null,
        startedAt: null,
        // Earliest wins: the signup moment anchors TTFF (P3.6) across
        // re-login; clear() keeps it for the same reason.
        setSession: ({ token, user }) =>
          set((s) => {
            // Tenant hygiene (P3.16): the SW caches API GETs by URL only — a
            // workspace switch (or cross-tenant re-login) must purge them so
            // cached tenant data never crosses a workspace on a shared device.
            if (user.workspaceId !== (s.user?.workspaceId ?? null)) void purgeApiCache();
            return { token, user, startedAt: s.startedAt ?? Date.now() };
          }),
        setToken: (token) => set({ token }),
        clear: () => {
          void purgeApiCache(); // logout: cached tenant data never outlives a session
          set({ token: null, user: null });
        },
      }),
      {
        name: SESSION_STORAGE_KEY,
        storage: createJSONStorage(() => localStorage),
      },
    ),
  );

export const useSessionStore = createSessionStore();

/** Auth routes (02_AppFlow §1) — never redirect-loop a screen the user is on. */
export function isAuthRoute(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/verify" ||
    pathname === "/forgot-password"
  );
}

/**
 * Called once from the SessionBridge (client only): plugs the store into the
 * P3.3 client — bearer source, silent-refresh rotation, and the 401-dead
 * branch (clear + route to /login, 02_AppFlow §1).
 */
export function connectSession(): void {
  setAuthTokenGetter(() => useSessionStore.getState().token);
  // Queue tenant stamp (P3.16 review fix I1): entries carry the workspace at
  // enqueue; flush refuses foreign-workspace entries (FAILED-KEPT, never
  // sent) so queued data never replays into another tenant.
  setQueueWorkspaceSource(() => useSessionStore.getState().user?.workspaceId ?? null);
  setAuthCallbacks({
    onToken: (token) => useSessionStore.getState().setToken(token),
    onUnauthorized: () => {
      useSessionStore.getState().clear();
      if (typeof window !== "undefined" && !isAuthRoute(window.location.pathname)) {
        window.location.assign("/login");
      }
    },
  });
}
