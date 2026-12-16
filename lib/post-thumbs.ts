import "server-only";
import sharp from "sharp";
import { fetchObject, headObject, presignDownload, uploadObject } from "./storage";

/**
 * A small picture of each published post, so the planner can still show it
 * after the upload itself is deleted (lib/scheduled-posts.ts deletes the
 * original once the post is live, to save storage). Kept at a fixed key per
 * post: thumbs/<post id>.jpg, about 480 px wide.
 */

export const postThumbKey = (postId: string) => `thumbs/${postId}.jpg`;

const isVideo = (key: string) => /\.(mp4|mov|m4v|webm)$/i.test(key);

/** Saves the thumbnail from the post's picture (or a video's cover). Best-effort: never throws. */
export async function keepPostThumbnail(postId: string, keys: (string | null | undefined)[]): Promise<void> {
  const source = keys.find((k): k is string => Boolean(k) && !isVideo(k as string));
  if (!source) return;
  try {
    const { buffer } = await fetchObject(source);
    const jpeg = await sharp(buffer, { failOn: "none" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize({ width: 480, withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
    await uploadObject(postThumbKey(postId), jpeg, "image/jpeg");
  } catch {
    /* no thumbnail: the planner shows an empty tile, as before */
  }
}

/**
 * The planner calendar's version of postMediaUrls: no storage check per post,
 * which took many seconds on a project with hundreds of posts. A posted one
 * gets its thumbnail, with the original as `fallbackUrl` for the minutes
 * before the thumbnail exists; the calendar tries them in that order.
 */
export async function calendarMediaUrls(p: Listable, expiresIn = 3600): Promise<{ imageUrl: string | null; coverUrl: string | null; fallbackUrl: string | null }> {
  const sign = (key: string | null | undefined) => (key ? presignDownload(key, undefined, expiresIn).catch(() => null) : null);
  if (p.status === "posted") {
    const thumb = await sign(postThumbKey(p.id));
    return { imageUrl: thumb, coverUrl: thumb, fallbackUrl: isVideo(p.media_key) ? null : await sign(p.media_key) };
  }
  return { imageUrl: await sign(p.media_key), coverUrl: await sign(p.cover_key), fallbackUrl: null };
}

type Listable = { id: string; status: string; media_key: string; cover_key?: string | null };

/**
 * The URLs the planner shows for a post. A post that has gone out uses its
 * thumbnail (the original upload is gone), or nothing if it has none.
 */
export async function postMediaUrls(p: Listable, expiresIn = 3600): Promise<{ imageUrl: string | null; coverUrl: string | null }> {
  if (p.status === "posted") {
    const thumb = postThumbKey(p.id);
    const has = await headObject(thumb).catch(() => null);
    // Just after publishing, the thumbnail is still being made and the
    // original is still there: show that meanwhile.
    const url = has
      ? await presignDownload(thumb, undefined, expiresIn).catch(() => null)
      : (await headObject(p.media_key).catch(() => null)) && !isVideo(p.media_key)
        ? await presignDownload(p.media_key, undefined, expiresIn).catch(() => null)
        : null;
    // Shown as a still: for a Reel it stands in for the cover.
    return { imageUrl: url, coverUrl: url };
  }
  return {
    imageUrl: await presignDownload(p.media_key, undefined, expiresIn).catch(() => null),
    coverUrl: p.cover_key ? await presignDownload(p.cover_key, undefined, expiresIn).catch(() => null) : null,
  };
}
