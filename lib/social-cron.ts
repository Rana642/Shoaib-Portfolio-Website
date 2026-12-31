import "server-only";
import { db } from "./dashboard/db";
import type { ScheduledPost } from "./dashboard/types";

/**
 * The social cron runs every minute, so a post goes out at its own time
 * (Shoaib, 2026-12-31). Everything else it does was built for a 15-minute
 * clock and stays on it: only the run on a quarter hour is a full one.
 */
export const isFullRun = (now: Date): boolean => now.getUTCMinutes() % 15 === 0;

/**
 * Whether a due post may be tried on this run. New posts and videos Instagram
 * is still processing: every minute. A held post, or one where only Google is
 * left, waits for a full run, so a backlog doesn't go out one a minute once a
 * login block ends.
 */
export function dueThisRun(post: Pick<ScheduledPost, "result">, fullRun: boolean): boolean {
  if (fullRun) return true;
  const result = (post.result ?? {}) as { held?: unknown; pending?: unknown; live?: unknown };
  if (result.held) return false;
  return Boolean(result.pending) || !result.live;
}

const PAUSE_KEY = "social-cron:paused";
const PAUSE_MS = 15 * 60_000;

/**
 * Meta's rate window is nearly used up: publish nothing for 15 minutes. Kept
 * in rate_limits (window_start = when the pause began), so it holds across runs.
 */
export async function pausePublishing(): Promise<void> {
  const { error } = await db.from("rate_limits").upsert({ key: PAUSE_KEY, count: 1, window_start: new Date().toISOString() });
  if (error) console.error("[social-cron] pause not saved:", error.message);
}

/** When publishing starts again, or null when it isn't paused. */
export async function publishingPausedUntil(now = Date.now()): Promise<string | null> {
  const { data, error } = await db.from("rate_limits").select("window_start").eq("key", PAUSE_KEY).maybeSingle();
  // Posts still go out when the pause can't be read; Meta's own limit is the backstop.
  if (error) console.error("[social-cron] pause not read:", error.message);
  if (!data) return null;
  const until = new Date(data.window_start as string).getTime() + PAUSE_MS;
  return until > now ? new Date(until).toISOString() : null;
}
