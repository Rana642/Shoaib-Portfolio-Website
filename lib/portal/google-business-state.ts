/**
 * The portal's Google Business sign-in, told apart from the dashboard's at the
 * shared callback by its state: "pgbp:<random>". The cookie holds the same
 * random value and the project the person started from. Pure, so it's tested.
 */

export const PORTAL_GBP_STATE_COOKIE = "gbp_portal_state";
const PREFIX = "pgbp:";
const COOKIE = /^([0-9a-f]{32})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const isPortalGbpState = (state: string | null): boolean => Boolean(state?.startsWith(PREFIX));

export function newPortalGbpState(random: string, projectId: string): { state: string; cookie: string } {
  return { state: PREFIX + random, cookie: `${random}.${projectId}` };
}

/** The project to connect, or null when the state isn't the one this browser started with. */
export function projectFromState(state: string | null, cookie: string | undefined): string | null {
  const found = COOKIE.exec(cookie ?? "");
  return found && state === PREFIX + found[1] ? found[2] : null;
}

/**
 * Why a new login may not take over, or null when it may. A project that
 * already posts to a location keeps it unless the new account manages it too:
 * picking the wrong Google account must not stop posts that work today.
 */
export function refuseTakeover(current: { name: string; title: string } | null, offered: { name: string }[]): string | null {
  if (!offered.length) return "That Google account doesn't manage any Business Profile. Sign in with the one that does.";
  if (current && !offered.some((l) => l.name === current.name)) return `That Google account doesn't manage "${current.title}", so nothing was changed. Sign in with the one that does.`;
  return null;
}
