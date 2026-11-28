import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Pure helpers for the client Drive backup API (app/api/backup/v1). No server-only
// import, so the tests can load them.

const KEY_PREFIX = "absbk_";
const KEY_SHAPE = /^absbk_[A-Za-z0-9_-]{43}$/;
export const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
export const DEFAULT_MAX_FILE_BYTES = 5 * 1024 ** 3;
const MIME = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,127}$/i;

export function hashBackupKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A new key: the full value is shown once, only its hash is stored. */
export function newBackupKey(): { key: string; hash: string; hint: string } {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, hash: hashBackupKey(key), hint: `${key.slice(0, 10)}…${key.slice(-4)}` };
}

export function bearerKey(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)$/.exec(header ?? "");
  return match && KEY_SHAPE.test(match[1]) ? match[1] : null;
}

export function cleanFileName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 200 || trimmed === "." || trimmed === "..") return null;
  if (/[\u0000-\u001f\u007f/\\]/.test(trimmed)) return null;
  return trimmed;
}

export type UploadRequest = { name: string; size: number; mimeType: string };

export function parseUploadRequest(body: unknown, maxBytes: number): UploadRequest | string {
  if (!body || typeof body !== "object") return "Send JSON: { name, size, mime_type }.";
  const { name, size, mime_type } = body as Record<string, unknown>;
  const clean = cleanFileName(name);
  if (!clean) return "name must be 1-200 characters, without slashes or control characters.";
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) return "size must be the file's size in bytes.";
  if (size > maxBytes) return `This key allows files up to ${maxBytes} bytes.`;
  const mimeType = mime_type === undefined ? "application/octet-stream" : mime_type;
  // Google's own types would create folders, Docs or shortcuts instead of a plain file.
  if (typeof mimeType !== "string" || !MIME.test(mimeType) || mimeType.toLowerCase().startsWith("application/vnd.google-apps")) {
    return "mime_type must be a normal file type, e.g. application/gzip.";
  }
  return { name: clean, size, mimeType };
}

export function inFolder(parents: unknown, folderId: string): boolean {
  return Array.isArray(parents) && parents.includes(folderId);
}

export function pageSizeOf(raw: string | null): number {
  const n = Number(raw ?? 50);
  return Number.isInteger(n) && n >= 1 && n <= 100 ? n : 50;
}

// The OAuth state for "connect your own Google Drive": bk:<key id>.<expiry seconds>.<hmac>.
// It shares Google's redirect with GBP and YouTube, so the prefix routes it.
export const BACKUP_STATE_PREFIX = "bk:";
const CONNECT_TTL_SECONDS = 30 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function connectSig(keyId: string, exp: number, secret: string): string {
  return createHmac("sha256", secret).update(`drive-backup-connect:${keyId}:${exp}`).digest("base64url");
}

export function connectState(keyId: string, nowMs: number, secret: string): string {
  const exp = Math.floor(nowMs / 1000) + CONNECT_TTL_SECONDS;
  return `${BACKUP_STATE_PREFIX}${keyId}.${exp}.${connectSig(keyId, exp, secret)}`;
}

/** The key id, only for a state we signed that has not expired. */
export function readConnectState(state: string, nowMs: number, secret: string): string | null {
  if (!state.startsWith(BACKUP_STATE_PREFIX)) return null;
  const [keyId = "", expRaw = "", sig = ""] = state.slice(BACKUP_STATE_PREFIX.length).split(".");
  const exp = Number(expRaw);
  if (!UUID.test(keyId) || !Number.isInteger(exp) || exp * 1000 < nowMs) return null;
  const expected = Buffer.from(connectSig(keyId, exp, secret));
  const got = Buffer.from(sig);
  return expected.length === got.length && timingSafeEqual(expected, got) ? keyId : null;
}

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export function grantedDriveFile(scope: string | undefined): boolean {
  return (scope ?? "").split(" ").includes(DRIVE_FILE_SCOPE);
}
