/**
 * The portal's Facebook sign-in, told apart from the dashboard's at the shared
 * callback by its state: "pfb:<random>". The cookie holds the same random
 * value. Pure, so it's tested.
 */

export const PORTAL_FB_STATE_COOKIE = "fb_portal_state";
const PREFIX = "pfb:";

export const isPortalFbState = (state: string | null): boolean => Boolean(state?.startsWith(PREFIX));

export const newPortalFbState = (random: string): { state: string; cookie: string } => ({ state: PREFIX + random, cookie: random });

/** Did this browser start the sign-in that just came back? */
export const portalFbStateMatches = (state: string | null, cookie: string | undefined): boolean =>
  /^[0-9a-f]{32}$/.test(cookie ?? "") && state === PREFIX + cookie;

export type TokenInfo = { valid: boolean; userId: string | null; scopes: string[] } | null;

/** After a client connects: may this login's token replace the stored one? Only
 *  its own earlier token or one that stopped working. A Page posting fine
 *  through another login is left alone, and so is one Meta couldn't tell about. */
export function mayReplaceToken(stored: TokenInfo, fbUserId: string): boolean {
  if (!stored) return false;
  return stored.userId === fbUserId || !stored.valid || stored.scopes.length === 0;
}

/** Did a stored token come from this login? By Meta's answer, else by the name saved with it. */
export function cameFromLogin(stored: TokenInfo, storedName: string | null, login: { fbUserId: string; name: string }): boolean {
  return stored?.userId ? stored.userId === login.fbUserId : storedName === login.name;
}
