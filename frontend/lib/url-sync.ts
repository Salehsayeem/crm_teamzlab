/**
 * FE-FIX-5 — offline same-URL navigation guard (P4.6 defect finding,
 * P4.6 report §6.3: live reload loop across the full 30s window on visited
 * (app) routes with the SW controlling).
 *
 * Mechanism (next 15.1.3 installed source): a URL-sync effect's
 * `router.replace(target)` dispatches ACTION_NAVIGATE even for the CURRENT
 * URL; offline the RSC fetch throws, `fetch-server-response.js` catches and
 * returns `flightData: url.toString()`, `navigate-reducer.js` turns a string
 * flightData into an MPA navigation (handleExternalUrl → mpaNavigation), and
 * `app-router.js` does `window.location.replace(url)` — a full document
 * reload the SW answers from SHELL_CACHE (visited route, sw.js navigation
 * handler), rebooting the page and re-firing the effect: a self-sustaining
 * same-URL reload loop. Failed Link prefetches feed the same catch but only
 * poison the prefetch-cache entry (no navigation until consumed), so the
 * loop's repeating driver is the same-URL dispatch itself — the guard lives
 * at those dispatch sites, not on prefetch or in the SW.
 *
 * Byte-identical pathname+search is the only skip: every real filter/view
 * change still dispatches (§6 URL-sync behavior unchanged, online unchanged).
 */
export function isNoopNavigation(
  target: string,
  current: Pick<Location, "pathname" | "search">,
): boolean {
  return target === `${current.pathname}${current.search}`;
}
