import type { ScheduledPost } from "@/lib/dashboard/types";
import type { PlatformPostResult } from "@/lib/social-post";

/**
 * One result per account. A retry is recorded next to the failure it fixed, so
 * an account that has any success counts as sent.
 */
export function settledResults(result: ScheduledPost["result"]): PlatformPostResult[] {
  const platforms = result?.platforms;
  if (!Array.isArray(platforms)) return [];
  const byAccount = new Map<string, PlatformPostResult>();
  for (const r of platforms as PlatformPostResult[]) {
    const key = `${r.platform}|${r.external_id}`;
    if (!byAccount.get(key)?.ok) byAccount.set(key, r);
  }
  return [...byAccount.values()];
}

/** Every account has the post, whatever the row's status still says. */
export function wentOutEverywhere(result: ScheduledPost["result"]): boolean {
  const settled = settledResults(result);
  return settled.length > 0 && settled.every((r) => r.ok);
}

/**
 * A post as the client may see it, or null when it stays with Shoaib:
 * - out on at least one platform reads as posted, listing only where it's live
 *   (the rest, and Meta's error text, are Shoaib's to fix);
 * - failed everywhere stays hidden;
 * - one Shoaib held back himself reads as "being prepared".
 */
export function clientPostView<T extends ScheduledPost>(post: T): T | null {
  if (post.status === "failed" || post.status === "posted") {
    const live = settledResults(post.result).filter((r) => r.ok);
    if (post.status === "failed" && !live.length) return null;
    return { ...post, status: "posted", result: { platforms: live } };
  }
  if (post.status === "needs_changes" && !post.uploaded_by_email) return { ...post, status: "pending_caption", review_note: null };
  return post;
}
