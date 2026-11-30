import { createHash, randomBytes } from "node:crypto";

// Keys for the WhatsApp watcher (app/api/wa-watch/v1/new): a script on Shoaib's PC asks for new inbound
// messages so a running Claude Code session hears about them. Only the key's SHA-256 is stored.

const KEY_SHAPE = /^abswatch_[A-Za-z0-9_-]{43}$/;

export function hashWatchKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function newWatchKey(): { key: string; hash: string } {
  const key = "abswatch_" + randomBytes(32).toString("base64url");
  return { key, hash: hashWatchKey(key) };
}

export function watchBearer(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)$/.exec(header ?? "");
  return match && KEY_SHAPE.test(match[1]) ? match[1] : null;
}

/** An ISO time from the query, at most 7 days back; anything else means "the last 10 minutes". */
export function afterOf(raw: string | null, nowMs: number): string {
  const t = raw ? Date.parse(raw) : NaN;
  const floor = nowMs - 7 * 86_400_000;
  return new Date(Number.isFinite(t) ? Math.max(t, floor) : nowMs - 10 * 60_000).toISOString();
}
