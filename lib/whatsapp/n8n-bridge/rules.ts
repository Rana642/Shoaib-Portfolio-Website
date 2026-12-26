// Rules of the n8n bridge, without database or network: who may call, which chats and Google files it reaches,
// and the shape of the events n8n gets.

import { createHash, timingSafeEqual } from "node:crypto";
import { parseTestNumbers } from "../booking-bot/config";

export type BridgeConfig = {
  key: string;
  webhookUrl: string;
  /** Digits of the one WhatsApp number this bot works on. */
  phone: string;
  /** Google files are served only from this Drive folder and the folders directly in it. */
  folderId: string;
  alertEmail: string;
  /** null: every customer. Otherwise only these WhatsApp ids. */
  testNumbers: string[] | null;
};

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

/** The API Vault entry "n8n_bridge". Null when anything is missing or wrong: a half-filled entry must not run. */
export function parseBridgeConfig(f: Record<string, string>): BridgeConfig | null {
  const key = (f.bridge_key ?? "").trim();
  const webhookUrl = (f.n8n_webhook_url ?? "").trim();
  const phone = digits(f.phone);
  const folderId = (f.drive_folder_id ?? "").trim();
  const alertEmail = (f.alert_email ?? "").trim();
  const audience = (f.test_numbers ?? "").trim();
  const everyone = audience.toLowerCase() === "all";
  const testNumbers = everyone ? null : parseTestNumbers(audience);
  if (key.length < 32 || !URL.canParse(webhookUrl) || new URL(webhookUrl).protocol !== "https:" || phone.length < 11) return null;
  if (!/^[\w-]{20,}$/.test(folderId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail)) return null;
  if (!everyone && !testNumbers?.length) return null; // a list we can't read must never mean "everyone"
  return { key, webhookUrl, phone, folderId, alertEmail, testNumbers };
}

const hash = (s: string) => createHash("sha256").update(s).digest();
export const keyMatches = (given: string | null, cfg: BridgeConfig) => !!given && timingSafeEqual(hash(given), hash(cfg.key));

export type Chat = { id: string; wa_id: string; account_phone: string | null };
export const mayReach = (cfg: BridgeConfig, chat: Chat) => digits(chat.account_phone) === cfg.phone && (cfg.testNumbers === null || cfg.testNumbers.includes(digits(chat.wa_id)));

type Raw = {
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
  referral?: { source_type?: string; source_id?: string };
};

/** What n8n gets for a customer's message, or null for what is not one (an emoji reaction). */
export function messageEvent(m: { contactId: string; wamid: string; type: string; raw: Record<string, unknown> }, waId: string) {
  if (m.type === "reaction") return null;
  const raw = m.raw as Raw;
  const pressed = raw.interactive?.button_reply ?? raw.interactive?.list_reply;
  const type = pressed || m.type === "button" ? "button" : m.type;
  return {
    kind: "message",
    type,
    contact_id: m.contactId,
    phone: digits(waId),
    message_id: m.wamid,
    text: pressed?.title ?? raw.button?.text ?? raw.text?.body ?? "",
    button_id: pressed?.id ?? raw.button?.payload ?? null,
    ad_id: raw.referral?.source_type === "ad" ? (raw.referral.source_id ?? null) : null,
  };
}

/**
 * The Google call behind a bridge path (the part after /google/), or null when it is not one of the few the bot needs.
 * The caller still has to check that the file is inside the bot's folder.
 */
export function googleTarget(method: string, path: string, search: string): { service: "google_sheets" | "google_drive"; fileId: string; url: string } | null {
  const sheet = path.match(/^sheets\/([\w-]{20,})\/values(:batchGet|:batchUpdate|\/[^/?#]+)$/);
  if (sheet) {
    const [, fileId, call] = sheet;
    const writes = call === ":batchUpdate" || call.endsWith(":append");
    if (method !== (writes ? "POST" : "GET")) return null;
    return { service: "google_sheets", fileId, url: `https://sheets.googleapis.com/v4/spreadsheets/${fileId}/values${call}${search}` };
  }
  const doc = path.match(/^drive\/([\w-]{20,})\/export$/);
  if (doc && method === "GET") return { service: "google_drive", fileId: doc[1], url: `https://www.googleapis.com/drive/v3/files/${doc[1]}/export?mimeType=text%2Fplain` };
  return null;
}

/** Labels the bot sets. A new one replaces the old one; labels staff added stay. */
const BOT_LABELS = ["warm", "intent", "qualified", "event", "training", "not-lead", "booked", "cancelled", "no-show", "visited"];
export const withLabels = (now: string[], next: string[]) => [...now.filter((t) => !BOT_LABELS.includes(t)), ...next.filter((t) => BOT_LABELS.includes(t))];

/** WhatsApp's own limits for a photo and a video. */
export const MEDIA_MAX_BYTES = { image: 5 * 1024 * 1024, video: 16 * 1024 * 1024 };
