import "server-only";
import { db } from "../../dashboard/db";
import { getGoogleAccessToken } from "../../google-oauth-token";
import { getVaultCredential } from "../../marketing-vault";
import { rateLimit } from "../../rate-limit";
import { fromEmail, isResendConfigured, resend } from "../../resend";
import { remember } from "../booking-bot/cache";
import { plainText, toInteractive } from "../booking-bot/messages";
import { sendInteractive, sendLocation, sendMedia, sendText, updateChat, type GuestMessage } from "../index";
import { googleTarget, mayReach, MEDIA_MAX_BYTES, messageEvent, parseBridgeConfig, withLabels, type BridgeConfig, type Chat } from "./rules";

/**
 * Connects one WhatsApp number to a bot that runs in n8n (docs/N8N-WHATSAPP-BRIDGE.md).
 * Off until the API Vault has a complete "n8n_bridge" entry.
 */

const log = (line: string) => console.error("[n8n-bridge]", line);

const vault = remember<BridgeConfig | null>({ freshMs: 60_000, staleMs: 60_000 });
const noEntry = (error: unknown) => {
  if (error instanceof Error && error.message.startsWith("No active")) return null; // the normal state of "off"
  throw error;
};
export const bridgeConfig = () =>
  vault("config", async () => {
    const fields = await getVaultCredential("n8n_bridge").catch(noEntry);
    return fields && parseBridgeConfig(fields);
  });

async function loadChat(contactId: unknown): Promise<(Chat & { tags: string[] }) | null> {
  if (typeof contactId !== "string" || !/^[0-9a-f-]{36}$/i.test(contactId)) return null;
  const { data } = await db.from("wa_contacts").select("id, wa_id, tags, wa_accounts(display_phone)").eq("id", contactId).maybeSingle();
  if (!data) return null;
  const account = data.wa_accounts as unknown as { display_phone: string | null } | null;
  return { id: data.id, wa_id: data.wa_id, tags: (data.tags as string[] | null) ?? [], account_phone: account?.display_phone ?? null };
}

// ---- ABS to n8n

async function deliver(cfg: BridgeConfig, event: object): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(cfg.webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bridge-Key": cfg.key },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(8_000),
        redirect: "error",
      });
      if (res.ok) return true;
      log(`n8n answered ${res.status}`);
      if (res.status < 500) return false;
    } catch (error) {
      log(`n8n not reached: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }
  return false;
}

/** Hands the customer messages a webhook just stored to the bot. Never throws. */
export async function forwardToN8n(messages: GuestMessage[]): Promise<void> {
  try {
    const cfg = await bridgeConfig();
    if (!cfg) return;
    for (const m of messages) {
      const chat = await loadChat(m.contactId);
      const event = chat && mayReach(cfg, chat) ? messageEvent(m, chat.wa_id) : null;
      if (!event || (await deliver(cfg, event))) continue;
      // The customer is waiting and the bot doesn't know: tell the salon, at most once an hour.
      if (await rateLimit("n8n-bridge-down", 1, 3600)) await emailAlert(cfg, "Bot tak message nahi pohancha", "WhatsApp par customer ka message aaya, magar bot (n8n) ne jawab nahi diya. WhatsApp khud dekh lein.");
    }
  } catch (error) {
    log(`forward failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

/** Staff answered or resolved a chat, so the bot goes quiet or starts again. Never throws. */
export async function tellN8nStaff(contactId: string, kind: "staff_replied" | "resolved", since?: string): Promise<void> {
  try {
    const cfg = await bridgeConfig();
    if (!cfg) return;
    const chat = await loadChat(contactId);
    if (!chat || !mayReach(cfg, chat)) return;
    // The phone app's automatic greeting is not a person.
    if (since && !(await (await import("../booking-bot/runner")).personWroteSince(contactId, since))) return;
    await deliver(cfg, { kind, contact_id: chat.id, phone: chat.wa_id });
  } catch (error) {
    log(`staff event failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

// ---- n8n to ABS

type Answer = { status: number; body: Record<string, unknown> };
const ok: Answer = { status: 200, body: { ok: true } };
/** 200 with an error: n8n reports it but does not try again, because trying again can't help. */
const refused = (error: string): Answer => ({ status: 200, body: { error } });

type Input = Record<string, unknown>;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

async function alreadySent(contactId: string, dedupe: string): Promise<boolean> {
  const { data, error } = await db.from("wa_messages").select("id").eq("contact_id", contactId).eq("raw->>dedupe", dedupe).limit(1);
  if (error) throw new Error(`dedupe check: ${error.code ?? error.message}`);
  return !!data?.length;
}

const sent = (r: { ok?: boolean; error?: string; mayHaveSent?: true }): Answer =>
  !r.error ? ok : r.mayHaveSent ? refused(r.error) : { status: 502, body: { error: r.error } };

export async function handleSend(cfg: BridgeConfig, b: Input): Promise<Answer> {
  const chat = await loadChat(b.contact_id);
  if (!chat || !mayReach(cfg, chat)) return { status: 403, body: { error: "not this bot's chat" } };
  const dedupe = str(b.dedupe, 300);
  if (!dedupe) return { status: 400, body: { error: "dedupe is missing" } };
  if (await alreadySent(chat.id, dedupe)) return ok;
  const raw = { kind: "n8n_bot", dedupe };
  const body = str(b.body, 4096);

  if (b.kind === "text" && body) return sent(await sendText(chat.id, body, "auto", raw));
  if (b.kind === "buttons" && body && Array.isArray(b.buttons)) {
    const buttons = (b.buttons as Input[]).map((x) => ({ id: str(x?.id, 256), title: str(x?.title, 20) })).filter((x) => x.id && x.title);
    if (!buttons.length) return { status: 400, body: { error: "no usable button" } };
    const message = { type: "buttons" as const, body, buttons };
    return sent(await sendInteractive(chat.id, toInteractive(message)!, plainText(message), raw));
  }
  if (b.kind === "location" && Number.isFinite(b.latitude) && Number.isFinite(b.longitude)) {
    const pin = { latitude: b.latitude as number, longitude: b.longitude as number, name: str(b.name, 100), address: str(b.address, 200) };
    return sent(await sendLocation(chat.id, pin, `📍 ${pin.name}`, raw));
  }
  if (b.kind === "media" && (b.media === "image" || b.media === "video")) return sendDriveMedia(cfg, chat.id, b.media, str(b.file, 200), str(b.folder, 80), body, raw);
  return { status: 400, body: { error: "this kind of message is not supported" } };
}

async function sendDriveMedia(cfg: BridgeConfig, contactId: string, media: "image" | "video", name: string, folder: string, caption: string, raw: Record<string, unknown>): Promise<Answer> {
  if (!name || !(await inFolder(cfg, folder))) return refused("the photo folder is not the bot's");
  const token = await getGoogleAccessToken("google_drive");
  const headers = { Authorization: `Bearer ${token}` };
  const quote = (s: string) => `'${s.replace(/[\\']/g, "\\$&")}'`;
  const q = new URLSearchParams({ q: `name = ${quote(name)} and ${quote(folder)} in parents and trashed = false`, fields: "files(id,size,mimeType)" });
  const found = await fetch(`https://www.googleapis.com/drive/v3/files?${q}`, { headers, signal: AbortSignal.timeout(15_000) });
  if (!found.ok) return { status: 502, body: { error: `Google Drive answered ${found.status}` } };
  const file = ((await found.json()) as { files?: { id: string; size?: string; mimeType: string }[] }).files?.[0];
  if (!file) return refused(`"${name}" is not in the photo folder`);
  if (!file.mimeType.startsWith(`${media}/`)) return refused(`"${name}" is not a ${media}`);
  if (Number(file.size) > MEDIA_MAX_BYTES[media]) return refused(`"${name}" is too big for WhatsApp`);
  const got = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`, { headers, signal: AbortSignal.timeout(30_000) });
  if (!got.ok) return { status: 502, body: { error: `Google Drive answered ${got.status}` } };
  return sent(await sendMedia(contactId, media, new Blob([await got.arrayBuffer()], { type: file.mimeType }), name, caption, raw));
}

export async function handleLabel(cfg: BridgeConfig, b: Input): Promise<Answer> {
  const chat = await loadChat(b.contact_id);
  if (!chat || !mayReach(cfg, chat)) return { status: 403, body: { error: "not this bot's chat" } };
  if (!Array.isArray(b.labels)) return { status: 400, body: { error: "labels are missing" } };
  const r = await updateChat(chat.id, { tags: withLabels(chat.tags, b.labels.filter((x): x is string => typeof x === "string")) });
  return "error" in r ? { status: 502, body: { error: String(r.error) } } : ok;
}

/** Always to the salon's own address from the vault, whatever n8n asks for. */
export async function handleEmail(cfg: BridgeConfig, b: Input): Promise<Answer> {
  const error = await emailAlert(cfg, str(b.subject, 200), str(b.text, 5000));
  return error ? { status: 502, body: { error } } : ok;
}

async function emailAlert(cfg: BridgeConfig, subject: string, text: string): Promise<string | null> {
  if (!subject || !text) return "subject or text is missing";
  if (!isResendConfigured) return "email is not set up";
  const { error } = await resend.emails.send({ from: fromEmail, to: cfg.alertEmail, subject: subject.replace(/[\r\n]+/g, " "), text });
  return error ? error.message : null;
}

const parents = remember<string[]>({ freshMs: 10 * 60_000, staleMs: 10 * 60_000 });
async function inFolder(cfg: BridgeConfig, fileId: string): Promise<boolean> {
  if (!/^[\w-]{20,}$/.test(fileId)) return false;
  const up = await parents(fileId, async () => {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=parents`, { headers: { Authorization: `Bearer ${await getGoogleAccessToken("google_drive")}` }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Google Drive answered ${res.status}`);
    return ((await res.json()) as { parents?: string[] }).parents ?? [];
  });
  return up.includes(cfg.folderId);
}

export async function handleGoogle(cfg: BridgeConfig, method: string, path: string, search: string, body?: string): Promise<Response> {
  const target = googleTarget(method, path, search);
  if (!target || !(await inFolder(cfg, target.fileId))) return Response.json({ error: "not one of the bot's files" }, { status: 403 });
  const res = await fetch(target.url, {
    method,
    headers: { Authorization: `Bearer ${await getGoogleAccessToken(target.service)}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  return new Response(await res.arrayBuffer(), { status: res.status, headers: { "Content-Type": res.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" } });
}
