/**
 * The parts of the AI and stock media APIs that need no network or database:
 * which addresses may be called, and pulling generated files out of answers.
 */

export const MEDIA_SERVICES = {
  openai: { base: "https://api.openai.com/v1/", auth: (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` }) },
  gemini: { base: "https://generativelanguage.googleapis.com/", auth: (key: string): Record<string, string> => ({ "x-goog-api-key": key }) },
  byteplus: { base: "https://ark.ap-southeast.bytepluses.com/api/v3/", auth: (key: string): Record<string, string> => ({ Authorization: `Bearer ${key}` }) },
  elevenlabs: { base: "https://api.elevenlabs.io/", auth: (key: string): Record<string, string> => ({ "xi-api-key": key }) },
} as const;

export type MediaService = keyof typeof MEDIA_SERVICES;

/** The address for a path, never outside the service's own API: the key goes wherever this points. */
export function apiUrl(service: MediaService, rawPath: string, query: Record<string, string | number | boolean> = {}): URL {
  const { base } = MEDIA_SERVICES[service];
  let path = rawPath.trim().replace(/^\/+/, "");
  if (service === "openai") path = path.replace(/^v1\//, "");
  if (service === "byteplus") path = path.replace(/^(api\/)?v3\//, "");
  if (!path || path.length > 300 || !/^[A-Za-z0-9_.:/-]+$/.test(path) || path.split("/").some((part) => part === "." || part === "..")) {
    throw new Error('Give only the API path, without the host or a "?" part (use query for that).');
  }
  const url = new URL(`./${path}`, base);
  if (!url.href.startsWith(base)) throw new Error("That path is outside this API.");
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  return url;
}

/** Nothing that leaves here may carry the key, such as an error that repeats the request. */
export function redact(text: string, key: string): string {
  return key ? text.replaceAll(key, "[key]").replaceAll(encodeURIComponent(key), "[key]") : text;
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

/** What a file is, told from its bytes first and the declared type second; null when it isn't media. */
export function mediaType(buf: Buffer, declared = ""): { mime: string; ext: string } | null {
  const ascii = (from: number, to: number) => buf.toString("latin1", from, to);
  let mime = "";
  if (buf.length > 12) {
    if (buf[0] === 0x89 && ascii(1, 4) === "PNG") mime = "image/png";
    else if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) mime = "image/jpeg";
    else if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") mime = "image/webp";
    else if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") mime = "audio/wav";
    else if (ascii(0, 4) === "GIF8") mime = "image/gif";
    else if (ascii(0, 4) === "OggS") mime = "audio/ogg";
    else if (ascii(0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe6) === 0xe2)) mime = "audio/mpeg";
    else if (ascii(4, 8) === "ftyp") mime = ascii(8, 11) === "M4A" ? "audio/mp4" : ascii(8, 10) === "qt" ? "video/quicktime" : "video/mp4";
    else if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) mime = "video/webm";
    else if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)?<svg[\s>]/i.test(ascii(0, 600))) mime = "image/svg+xml";
  }
  if (!mime) {
    const said = declared.split(";")[0].trim().toLowerCase();
    mime = said === "audio/mp3" ? "audio/mpeg" : said === "audio/x-wav" ? "audio/wav" : said;
  }
  return EXT[mime] ? { mime, ext: EXT[mime] } : null;
}

const LONG = 2000;
const isBase64 = (s: string) => s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);

/**
 * Replaces every long base64 string in an answer: a picture, sound or video is
 * saved and becomes its link, anything else is left out, so the chat gets
 * links and not megabytes of letters.
 */
export async function liftMedia(value: unknown, save: (file: Buffer, type: { mime: string; ext: string }) => Promise<string>): Promise<{ value: unknown; links: string[] }> {
  const links: string[] = [];
  const walk = async (node: unknown, mime: string): Promise<unknown> => {
    if (typeof node === "string") {
      if (node.length < LONG) return node;
      const inline = /^data:([\w/+.-]+);base64,/.exec(node);
      const data = inline ? node.slice(inline[0].length) : node;
      if (!isBase64(data)) return node;
      const file = Buffer.from(data, "base64");
      const type = mediaType(file, inline?.[1] ?? mime);
      if (!type) return `[${node.length} characters of data left out]`;
      const link = await save(file, type);
      links.push(link);
      return link;
    }
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      for (const item of node) out.push(await walk(item, mime));
      return out;
    }
    if (node && typeof node === "object") {
      const entries = node as Record<string, unknown>;
      const own = [entries.mime_type, entries.mimeType].find((m): m is string => typeof m === "string") ?? "";
      const out: Record<string, unknown> = {};
      for (const [name, item] of Object.entries(entries)) out[name] = await walk(item, /signature/i.test(name) ? "" : own);
      return out;
    }
    return node;
  };
  return { value: await walk(value, ""), links };
}

/** { "$file_base64": "https://…" } or { "$file_data_uri": "https://…" } anywhere in a body becomes that file's content. */
export async function fillFiles(value: unknown, load: (url: string) => Promise<{ buffer: Buffer; contentType: string }>): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => fillFiles(item, load)));
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value);
  if (entries.length === 1 && typeof entries[0][1] === "string" && (entries[0][0] === "$file_base64" || entries[0][0] === "$file_data_uri")) {
    const { buffer, contentType } = await load(entries[0][1]);
    const base64 = buffer.toString("base64");
    return entries[0][0] === "$file_base64" ? base64 : `data:${mediaType(buffer, contentType)?.mime ?? (contentType || "application/octet-stream")};base64,${base64}`;
  }
  return Object.fromEntries(await Promise.all(entries.map(async ([name, item]) => [name, await fillFiles(item, load)] as const)));
}

/** US dollars per million tokens, from OpenAI's model pages (checked 2026-12-17). */
const IMAGE_RATES = { text: 5, image: 8, output: 30 };

/** What a call cost, as far as its answer says; null when it doesn't. */
export function costOf(service: MediaService, model: unknown, answer: unknown, headers: Headers): string | null {
  if (service === "elevenlabs") {
    const credits = headers.get("character-cost");
    return credits ? `${credits} ElevenLabs credits` : null;
  }
  const usage = (answer as { usage?: { output_tokens?: number; input_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } } } | null)?.usage;
  if (service === "openai" && typeof model === "string" && /^gpt-image-2\.[56]/.test(model) && typeof usage?.output_tokens === "number") {
    const image = usage.input_tokens_details?.image_tokens ?? 0;
    const text = usage.input_tokens_details?.text_tokens ?? Math.max(0, (usage.input_tokens ?? 0) - image);
    return `about $${((text * IMAGE_RATES.text + image * IMAGE_RATES.image + usage.output_tokens * IMAGE_RATES.output) / 1e6).toFixed(4)} (worked out from the tokens used)`;
  }
  return null;
}
