import "server-only";
import { randomUUID } from "node:crypto";
import { KB_KEY_PREFIX, kbFileUrl } from "../kb-files";
import { getVaultCredential } from "../marketing-vault";
import { fetchPublicUrl } from "../safe-fetch";
import { uploadObject } from "../storage";
import { MEDIA_SERVICES, apiUrl, costOf, fillFiles, liftMedia, mediaType, redact, type MediaService } from "./core";

/** Calls to the media APIs whose keys sit in the API Vault, for the admin MCP (lib/mcp-media-tools.ts). */

const MB = 1024 * 1024;
const MAX_ANSWER = 120 * MB;
const MAX_INPUT = 25 * MB;
// Cloudflare drops a request after 100 seconds.
const TIMEOUT_MS = 90_000;

async function vaultKey(service: string): Promise<string> {
  const key = (await getVaultCredential(service)).api_key?.trim();
  if (!key) throw new Error(`The '${service}' entry in the API Vault has no api_key.`);
  return key;
}

/** Keeps a generated or downloaded file in our own storage and returns its permanent link. */
async function keepMedia(file: Buffer, type: { mime: string; ext: string }, name = "media"): Promise<string> {
  const key = `${KB_KEY_PREFIX}ai-media/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${type.ext}`;
  await uploadObject(key, file, type.mime);
  return kbFileUrl(key, name);
}

async function readAll(res: Response, max: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`The answer is larger than ${max / MB} MB.`);
    }
    chunks.push(value);
  }
}

type Values = Record<string, string | number | boolean>;

export type MediaRequest = {
  service: MediaService;
  path: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Values;
  body?: Record<string, unknown>;
  /** Sent as a multipart form instead of JSON. */
  form?: Values;
  files?: { field: string; url: string; filename?: string }[];
};

export async function mediaApiRequest(req: MediaRequest): Promise<{ answer: unknown; links: string[]; cost: string | null }> {
  const url = apiUrl(req.service, req.path, req.query);
  const key = await vaultKey(req.service);
  const load = (link: string) => fetchPublicUrl(link, MAX_INPUT, 30_000);

  let body: BodyInit | undefined;
  const headers = { ...MEDIA_SERVICES[req.service].auth(key) };
  if (req.method !== "GET" && (req.form || req.files?.length)) {
    const form = new FormData();
    for (const [name, value] of Object.entries(req.form ?? {})) form.append(name, String(value));
    for (const f of req.files ?? []) {
      const { buffer, contentType, url: from } = await load(f.url);
      const type = mediaType(buffer, contentType);
      form.append(f.field, new Blob([new Uint8Array(buffer)], { type: type?.mime ?? contentType }), f.filename ?? (from.pathname.split("/").pop() || `file.${type?.ext ?? "bin"}`));
    }
    body = form;
  } else if (req.method !== "GET" && req.body) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(await fillFiles(req.body, load));
  }

  let res: Response;
  let raw: Buffer;
  let declared: string;
  try {
    res = await fetch(url, { method: req.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const moved = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (moved) {
      // A download kept on another host: fetched without the key.
      const file = await fetchPublicUrl(new URL(moved, url).href, MAX_ANSWER, TIMEOUT_MS);
      raw = file.buffer;
      declared = file.contentType;
    } else {
      raw = await readAll(res, MAX_ANSWER);
      declared = res.headers.get("content-type") ?? "";
    }
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error(`No answer within ${TIMEOUT_MS / 1000} seconds.${req.method === "GET" ? "" : " It may still have run and been charged, so check the account's usage before sending it again."}`);
    }
    throw new Error(redact(error instanceof Error ? error.message : String(error), key));
  }

  const model = req.body?.model ?? req.form?.model;
  const looksJson = /json/i.test(declared) || /^\s*[[{]/.test(raw.toString("utf8", 0, 50));
  const type = looksJson || res.status >= 400 ? null : mediaType(raw, declared);
  if (type) {
    const link = await keepMedia(raw, type, req.service);
    return { answer: { type: type.mime, bytes: raw.length }, links: [link], cost: costOf(req.service, model, null, res.headers) };
  }
  const text = redact(raw.toString("utf8"), key);
  if (res.status >= 400) throw new Error(`${req.service} answered HTTP ${res.status}: ${text.slice(0, 2000)}`);
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : { ok: true };
  } catch {
    json = text;
  }
  const lifted = await liftMedia(json, (file, t) => keepMedia(file, t, req.service));
  return { answer: lifted.value, links: lifted.links, cost: costOf(req.service, model, json, res.headers) };
}

/** Keeps a file from a link that will expire, such as a BytePlus video, or from Pixabay. */
export async function saveMediaFromUrl(link: string, name?: string): Promise<{ saved: string; type: string; bytes: number }> {
  const { buffer, contentType } = await fetchPublicUrl(link, MAX_ANSWER, TIMEOUT_MS);
  const type = mediaType(buffer, contentType);
  if (!type) throw new Error("That link isn't a picture, sound or video.");
  return { saved: await keepMedia(buffer, type, name), type: type.mime, bytes: buffer.length };
}

export type PixabaySearch = {
  type: "image" | "video";
  q: string;
  page?: number;
  per_page?: number;
  order?: "popular" | "latest";
  category?: string;
  orientation?: "all" | "horizontal" | "vertical";
  image_type?: "all" | "photo" | "illustration" | "vector";
  min_width?: number;
  min_height?: number;
};

type PixabayVideo = { url: string; width: number; height: number };

export async function pixabaySearch({ type, orientation, image_type, ...common }: PixabaySearch) {
  const key = await vaultKey("pixabay");
  const url = new URL(type === "video" ? "https://pixabay.com/api/videos/" : "https://pixabay.com/api/");
  const params = { per_page: 12, safesearch: true, ...common, ...(type === "image" ? { orientation, image_type } : {}) };
  for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, String(value));
  url.searchParams.set("key", key);
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = redact(await res.text(), key);
  if (!res.ok) throw new Error(`Pixabay answered HTTP ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text) as { total: number; hits: (Record<string, unknown> & { videos?: Record<string, PixabayVideo> })[] };
  return {
    total: json.total,
    results: json.hits.map((h) => ({
      page: h.pageURL,
      tags: h.tags,
      by: h.user,
      ...(type === "video"
        ? {
            seconds: h.duration,
            files: Object.entries(h.videos ?? {})
              .filter(([, v]) => v.url)
              .map(([size, v]) => ({ size, width: v.width, height: v.height, url: v.url })),
          }
        : { width: h.imageWidth, height: h.imageHeight, preview: h.webformatURL, url: h.largeImageURL }),
    })),
  };
}

/** One free call per key: does it work, and what's left where the service says so. */
export async function mediaApiStatus(): Promise<Record<string, string>> {
  const models = async (service: MediaService, path: string, field: string, query?: Values) => {
    const { answer } = await mediaApiRequest({ service, path, method: "GET", query });
    return `works, ${((answer as Record<string, unknown[]>)[field] ?? []).length} models`;
  };
  const checks: Record<string, () => Promise<string>> = {
    openai: () => models("openai", "models", "data"),
    gemini: () => models("gemini", "v1beta/models", "models", { pageSize: 1000 }),
    byteplus: () => models("byteplus", "models", "data"),
    elevenlabs: async () => {
      const { answer } = await mediaApiRequest({ service: "elevenlabs", path: "v1/user/subscription", method: "GET" });
      const s = answer as { tier: string; character_count: number; character_limit: number };
      return `works, ${s.tier} plan, ${s.character_limit - s.character_count} of ${s.character_limit} credits left`;
    },
    pixabay: async () => {
      await pixabaySearch({ type: "image", q: "hotel", per_page: 3 });
      return "works, free";
    },
  };
  const failed = (e: unknown) => `not working: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`;
  return Object.fromEntries(await Promise.all(Object.entries(checks).map(async ([name, check]) => [name, await check().catch(failed)] as const)));
}
