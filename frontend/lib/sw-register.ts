/**
 * SW registration (P3.16) — production-build ONLY: `next dev` + HMR must
 * never register the worker (e2e boots next dev, so no real SW runs in e2e —
 * by design; the queue is client-side and testable without one). Failure is
 * swallowed: the SW must never block or break the app.
 */

export const SW_URL = "/sw.js";

type RegisterFn = (swUrl: string) => Promise<unknown>;

const defaultRegister: RegisterFn = (swUrl) =>
  typeof navigator !== "undefined" && "serviceWorker" in navigator
    ? navigator.serviceWorker.register(swUrl)
    : Promise.reject(new Error("serviceWorker unavailable"));

export function registerServiceWorker(register: RegisterFn = defaultRegister): void {
  if (process.env.NODE_ENV !== "production") return;
  try {
    register(SW_URL).catch(() => {
      // SW failure must never break the app — app still works fully online.
    });
  } catch {
    // A synchronous throw (or missing SW support) is swallowed too.
  }
}

/**
 * Tenant/session hygiene (brief): SW-cached API responses are keyed by URL
 * only, so cached tenant data must never outlive or cross a session on a
 * shared device. Purged on session clear/logout and on a workspace switch
 * (session store calls this). Client-side Cache API — works with or without
 * a controlling worker; cache names carry the `bikri-api` bucket prefix
 * (see public/sw.js).
 */
export async function purgeApiCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await Promise.all(
      (await caches.keys())
        .filter((name) => name.startsWith("bikri-api"))
        .map((name) => caches.delete(name)),
    );
  } catch {
    // Storage failures must not break logout/switch flows.
  }
}
