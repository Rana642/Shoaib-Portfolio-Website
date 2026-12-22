// Small decisions the runner makes before and after the conversation engine. Pure, no I/O.

import { isOptInYes, isStartWord, isStopWord } from "../words";
import type { BotInput } from "./engine";

/** The part of a stored guest message the bot needs (Meta's own message object is in `raw`). */
export type BotGuestMessage = {
  accountId: string;
  contactId: string;
  wamid: string;
  type: string;
  body: string | null;
  at: string;
  raw: Record<string, unknown>;
};

type Replies = {
  interactive?: { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string }; nfm_reply?: { response_json?: unknown } };
  button?: { text?: string; payload?: string };
};

/** What the guest sent, in the engine's terms: a typed text, a tap on a button or list row, or a photo/document (a receipt). */
export function botInputFrom(m: BotGuestMessage, extra: { phone: string; profileName?: string | null; ref?: { src: string; code: string | null } | null; receiptLink?: string }): BotInput {
  const base = { phone: extra.phone, profileName: extra.profileName ?? null, ref: extra.ref ?? null, receiptLink: extra.receiptLink };
  const raw = m.raw as Replies;
  if (m.type === "interactive") {
    const b = raw.interactive?.button_reply;
    if (b?.id) return { ...base, kind: "button", id: b.id, text: b.title };
    const l = raw.interactive?.list_reply;
    if (l?.id) return { ...base, kind: "list", id: l.id, text: l.title };
    // A filled-in form (a WhatsApp Flow) comes back as the answers it collected.
    if (raw.interactive?.nfm_reply) return { ...base, kind: "form", form: raw.interactive.nfm_reply.response_json };
    return { ...base, kind: "other" };
  }
  // A button on a photo card, when it comes with our own id ("w_King Room") behind its words.
  if (m.type === "button" && raw.button?.payload && /^[wp]_./.test(raw.button.payload)) return { ...base, kind: "button", id: raw.button.payload, text: raw.button.text };
  if (m.type === "button" && raw.button?.text) return { ...base, kind: "text", text: raw.button.text };
  if (m.type === "text") return { ...base, kind: "text", text: m.body ?? "" };
  if (m.type === "image" || m.type === "document") return { ...base, kind: "media", text: m.body ?? undefined };
  return { ...base, kind: "other" };
}

export type QuietReason = "opted_out" | "staff_chatting" | "stop_or_start" | "opt_in_answer" | "reaction";

/**
 * When the bot must say nothing: the guest opted out, staff are already answering this chat (Intervened and not
 * resolved since), the message is a STOP/START (handled elsewhere), or it is the YES to our marketing opt-in question.
 * An emoji reaction asks nothing, so it gets no answer either.
 */
export function quietReason(
  contact: { opted_out_at: string | null; intervened_at: string | null; resolved_at: string | null },
  m: Pick<BotGuestMessage, "type" | "body">,
  optInQuestionOpen: boolean
): QuietReason | null {
  if (contact.opted_out_at) return "opted_out";
  if (m.type === "reaction") return "reaction";
  if (contact.intervened_at && !(contact.resolved_at && new Date(contact.resolved_at) >= new Date(contact.intervened_at))) return "staff_chatting";
  if (m.type === "text" && (isStopWord(m.body) || isStartWord(m.body))) return "stop_or_start";
  if (m.type === "text" && optInQuestionOpen && isOptInYes(m.body)) return "opt_in_answer";
  return null;
}

/** How long an unfinished conversation is remembered after the guest's last message. */
const SESSION_HOURS = 24;

/**
 * A conversation parked with staff ("handoff") starts afresh once staff have resolved the chat after that. Any conversation
 * also starts afresh when the guest comes back a day later, so an old handoff or half-answered question can't leave a
 * returning guest without a proper answer. A booking waiting for its receipt has its own hold time and is kept.
 */
export function sessionStillValid(session: { step: string; updatedAt: string } | null, resolvedAt: string | null, nowMs?: number): boolean {
  if (!session) return false;
  if (nowMs !== undefined && session.step !== "await_receipt" && nowMs - new Date(session.updatedAt).getTime() > SESSION_HOURS * 3600_000) return false;
  if (session.step === "handoff" && resolvedAt && new Date(resolvedAt) > new Date(session.updatedAt)) return false;
  return true;
}

export type HoldAction = "release" | "remind" | "none";

/** An unpaid booking is held for its hold time: one reminder when 30 minutes are left (or half the time, if shorter), then release. */
export function holdAction(s: { holdUntil: string | null; remindedAt: string | null }, nowMs: number, holdMinutes: number): HoldAction {
  if (!s.holdUntil) return "none";
  const left = new Date(s.holdUntil).getTime() - nowMs;
  if (left <= 0) return "release";
  const remindWindow = Math.min(30, Math.floor(holdMinutes / 2)) * 60_000;
  if (!s.remindedAt && left <= remindWindow) return "remind";
  return "none";
}

export const ALERT_REPEAT_MINUTES = 10;
export const ALERT_MAX = 3;

/**
 * A guest was handed to staff and an alert went out. "stop": a person has answered (or the alerts are used up), nothing
 * more to send. "repeat": 10 minutes have passed with no answer. "wait": not yet.
 */
export function alertAction(a: { at: string; tries: number }, answered: boolean, nowMs: number): "stop" | "repeat" | "wait" {
  if (answered || a.tries >= ALERT_MAX) return "stop";
  return nowMs - new Date(a.at).getTime() >= ALERT_REPEAT_MINUTES * 60_000 ? "repeat" : "wait";
}
