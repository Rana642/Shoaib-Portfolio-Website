/**
 * What gets saved when a portal page fails, shared by the error page, its
 * API route and instrumentation.ts. Pure, so it can be tested.
 */

export type PortalErrorReport = {
  code: string;
  /** "server" has the real error; "browser" is what the person's browser saw. */
  from: "server" | "browser";
  at: string;
  /** Without the query string: those can carry sign-in tokens. */
  path: string;
  message: string;
  stack: string | null;
  userId: string | null;
  details: Record<string, string>;
};

/** The short code on the error page. A server error's own digest, so the page and the server's record match. */
export function errorCode(digest: string | undefined, random: () => string = () => crypto.randomUUID()): string {
  const own = (digest ?? "").split("@")[0].replace(/[^A-Za-z0-9]/g, "").slice(0, 20);
  return own || `B${random().replace(/[^A-Za-z0-9]/g, "").slice(0, 7).toUpperCase()}`;
}

export const pathOnly = (path: string) => path.split(/[?#]/)[0].slice(0, 200);

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/** The browser's report, with everything it sent checked and cut to size. Null when it isn't one. */
export function readBrowserReport(body: unknown, userId: string, now = new Date()): PortalErrorReport | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const code = text(b.code, 40);
  const path = pathOnly(text(b.path, 2000));
  if (!/^[A-Za-z0-9]{1,20}$/.test(code) || !/^\/portal(\/|$)/.test(path)) return null;
  return {
    code,
    from: "browser",
    at: now.toISOString(),
    path,
    message: text(b.message, 1000),
    stack: text(b.stack, 5000) || null,
    userId,
    details: { browser: text(b.browser, 300), translated: b.translated === true ? "yes" : "no", online: b.online === false ? "no" : "yes" },
  };
}

/** portal-errors/2026-12-17/073015-B1A2C3D-browser.json */
export function reportKey(r: Pick<PortalErrorReport, "at" | "code" | "from">): string {
  return `portal-errors/${r.at.slice(0, 10)}/${r.at.slice(11, 19).replace(/:/g, "")}-${r.code}-${r.from}.json`;
}

/** At most `max` per key in `windowMs`. In memory on purpose: it has to work while the database is down. */
export function memoryLimit(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()): boolean => {
    for (const [k, times] of hits) if (times[times.length - 1] <= now - windowMs) hits.delete(k);
    const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= max) return false;
    hits.set(key, [...recent, now]);
    return true;
  };
}
