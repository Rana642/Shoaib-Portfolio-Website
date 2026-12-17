/**
 * A page that broke only because an answer from the server was cut off on the
 * way, or because the tab is older than the version that's live. Loading it
 * again fixes both, so the error pages do that by themselves.
 */

const LOST = /network ?error|failed to fetch|load failed|connection closed|unexpected response was received|chunkloaderror|loading (css )?chunk|server action/i;

export function isLostPage(error: { name?: string; message?: string; digest?: string }): boolean {
  // A digest means the server itself failed on this page.
  return !error.digest && LOST.test(`${error.name ?? ""} ${error.message ?? ""}`);
}

const WINDOW_MS = 5 * 60 * 1000;
const MAX_RELOADS = 2;

/** The reloads to remember when one more is allowed, or null: never more than two in five minutes, so a page can't loop. */
export function nextReloads(stored: string | null, now: number): number[] | null {
  let times: unknown;
  try {
    times = JSON.parse(stored ?? "[]");
  } catch {
    times = [];
  }
  const recent = (Array.isArray(times) ? times : []).filter((t): t is number => typeof t === "number" && t <= now && t > now - WINDOW_MS);
  return recent.length < MAX_RELOADS ? [...recent, now] : null;
}
