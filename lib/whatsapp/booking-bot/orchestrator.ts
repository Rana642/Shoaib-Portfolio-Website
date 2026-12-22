// What happens when a guest message arrives for a number that has the booking bot on: should the bot answer, what does
// it say, what is saved. All the outside world (database, WhatsApp, the hotel) comes in through `deps`, so this is
// tested without any of them. runner.ts supplies the real ones.

import { handle, type BotConfig, type BotOutput, type BotSession, type HotelApi } from "./engine";
import { ALERT_REPEAT_MINUTES, alertAction, botInputFrom, quietReason, sessionStillValid, type BotGuestMessage } from "./input";
import { plainText, toInteractive } from "./messages";
import type { MapPin } from "../../socially-snap/client";
import { isOptInYes } from "../words";

export type StoredSession = { session: BotSession; lastWamid: string | null; updatedAt: string };
export type ContactRow = {
  id: string; wa_id: string; name: string | null; ref_source: string | null; ref_code: string | null;
  opted_out_at: string | null; intervened_at: string | null; resolved_at: string | null;
};
type SendResult = { ok?: true; error?: string; /** Not confirmed, but the guest may have it. */ mayHaveSent?: true };

/**
 * Where the time went, kept with the answer (wa_get_messages shows it): from the guest's phone to this code, reading what we
 * know, and deciding the answer (with the hotel's website when prices are needed). Milliseconds.
 */
export type AnswerTimes = { arrived: number; read: number; decided: number };

export interface RunnerDeps {
  /** null when the bot is off for this number (or the number isn't a hotel with a booking API). */
  account(accountId: string): Promise<{ config: BotConfig; api: HotelApi } | null>;
  contact(contactId: string): Promise<ContactRow | null>;
  loadSession(contactId: string): Promise<StoredSession | null>;
  saveSession(contactId: string, accountId: string, s: BotSession, wamid: string): Promise<void>;
  optInOpen(contactId: string, atIso: string): Promise<boolean>;
  /**
   * Has a PERSON (staff) written to this guest since then? The WhatsApp Business app sends an automatic greeting from the phone,
   * and the inbox sees it as staff replying; a message that went to many guests word for word is canned, not a person.
   */
  staffIsChatting(contactId: string, sinceIso: string): Promise<boolean>;
  sendText(contactId: string, body: string, ms?: AnswerTimes): Promise<SendResult>;
  sendInteractive(contactId: string, interactive: Record<string, unknown>, summary: string, ms?: AnswerTimes): Promise<SendResult>;
  /** Have the shown prices ready before the guest asks for them. */
  warmRates?(api: HotelApi): Promise<void>;
  sendLocation(contactId: string, pin: MapPin, summary: string, ms?: AnswerTimes): Promise<SendResult>;
  recordBooking(contactId: string, created: NonNullable<BotOutput["created"]>): Promise<void>;
  /** Mark the chat Intervened, so staff see it. */
  handoff(contactId: string): Promise<void>;
  /** Tell staff something needs them (email). Does nothing when the number has no alert address. */
  alertStaff(contactId: string, config: BotConfig, body: string): Promise<SendResult>;
  tag(contactId: string, tags: NonNullable<BotOutput["tags"]>): Promise<void>;
  now(): Date;
  receiptLinkFor(contactId: string): string;
  log?(line: string): void;
}

export type RunResult = { ran: boolean; reason?: string; sent?: number };

/** Staff messages count for 24 hours, but not the ones from before the chat was resolved: Resolve hands the guest back to the bot. */
const staffSince = (resolvedAt: string | null, nowMs: number) => new Date(Math.max(nowMs - 24 * 3600_000, resolvedAt ? new Date(resolvedAt).getTime() : 0)).toISOString();

const windowClosed = (error?: string) => !!error && /24-hour|reply window/i.test(error);

export async function processGuestMessage(m: BotGuestMessage, deps: RunnerDeps): Promise<RunResult> {
  const begin = deps.now().getTime();
  const [account, contact] = await Promise.all([deps.account(m.accountId), deps.contact(m.contactId)]);
  if (!account) return { ran: false, reason: "bot_off" };
  if (!contact) return { ran: false, reason: "no_contact" };
  // During a test real guests get nothing from the bot: no answer, no label, no alert.
  const testers = account.config.testNumbers;
  if (testers && !testers.includes(contact.wa_id.replace(/\D/g, ""))) return { ran: false, reason: "not_a_test_number" };

  const optIn = m.type === "text" && isOptInYes(m.body) ? await deps.optInOpen(contact.id, m.at) : false;
  // "Intervened" only silences the bot when a person really took the chat (not the phone app's canned greeting).
  const intervenedOpen = !!contact.intervened_at && !(contact.resolved_at && new Date(contact.resolved_at) >= new Date(contact.intervened_at));
  const [staffActive, stored] = await Promise.all([
    intervenedOpen ? deps.staffIsChatting(contact.id, staffSince(contact.resolved_at, deps.now().getTime())) : false,
    deps.loadSession(contact.id),
  ]);
  const quiet = quietReason(staffActive ? contact : { ...contact, intervened_at: null }, m, optIn);
  if (quiet) return { ran: false, reason: quiet };

  if (stored?.lastWamid === m.wamid) return { ran: false, reason: "already_handled" }; // a webhook retry
  const session = stored && sessionStillValid({ step: stored.session.step, updatedAt: stored.updatedAt }, contact.resolved_at, deps.now().getTime()) ? stored.session : null;

  const input = botInputFrom(m, {
    phone: contact.wa_id,
    profileName: contact.name,
    ref: contact.ref_source ? { src: contact.ref_source, code: contact.ref_code } : null,
    receiptLink: deps.receiptLinkFor(contact.id),
  });

  const read = deps.now().getTime();
  const warm = account.config.staffBooks ? deps.warmRates?.(account.api).catch(() => {}) : undefined;
  let out: BotOutput;
  try {
    out = await handle(session, input, { api: account.api, now: deps.now, config: account.config });
  } catch (error) {
    deps.log?.(`engine failed: ${error instanceof Error ? error.message : String(error)}`);
    return { ran: false, reason: "error" };
  }

  const decided = deps.now().getTime();
  const ms: AnswerTimes = { arrived: begin - new Date(m.at).getTime(), read: read - begin, decided: decided - read };

  // Remembered with the conversation, so the alert can be repeated until a person answers (sweepStaffAlerts).
  if (out.handoff && out.staffAlert && account.config.alertEmail) {
    out = { ...out, session: { ...out.session, data: { ...out.session.data, alert: { at: deps.now().toISOString(), text: out.staffAlert, tries: 1 } } } };
  }

  // Save first: a booking may just have been made, and a retry must not make a second one.
  await deps.saveSession(contact.id, m.accountId, out.session, m.wamid);
  if (out.created) await deps.recordBooking(contact.id, out.created).catch((e) => deps.log?.(`recordBooking failed: ${e instanceof Error ? e.message : e}`));

  let sent = 0;
  for (const msg of out.messages) {
    let r: SendResult;
    const interactive = toInteractive(msg);
    if (!interactive && msg.type !== "location") r = await deps.sendText(contact.id, plainText(msg), ms);
    else {
      r = await (msg.type === "location" ? deps.sendLocation(contact.id, msg.pin, plainText(msg), ms) : deps.sendInteractive(contact.id, interactive!, plainText(msg), ms));
      // A number that can't show buttons or a pin still gets the same words, to be answered by typing.
      // Not a pin that may have arrived after all: the address follows anyway, and a guest must not get it twice.
      if (r.error && !windowClosed(r.error) && !(msg.type === "location" && r.mayHaveSent)) r = await deps.sendText(contact.id, plainText(msg));
    }
    if (r.error) {
      deps.log?.(`send failed: ${r.error}`);
      if (windowClosed(r.error)) break;
      continue;
    }
    sent += 1;
  }
  if (out.handoff) await deps.handoff(contact.id).catch((e) => deps.log?.(`handoff failed: ${e instanceof Error ? e.message : e}`));
  if (out.tags) await deps.tag(contact.id, out.tags).catch((e) => deps.log?.(`tag failed: ${e instanceof Error ? e.message : e}`));
  if (out.staffAlert && account.config.alertEmail) {
    const r = await deps.alertStaff(contact.id, account.config, out.staffAlert).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }) as SendResult);
    if (r.error) deps.log?.(`staff alert failed: ${r.error}`);
  }
  await warm; // the server may stop working for us once this returns
  return { ran: true, sent };
}

export type WaitingAlert = { contactId: string; accountId: string; data: BotSession["data"]; updatedAt: string };
export interface AlertDeps {
  /** Handed-over chats whose last alert is older than this time, longest waiting first. */
  waiting(olderThanIso: string): Promise<WaitingAlert[]>;
  /** A person has written to the guest since then, or the chat was resolved. */
  answered(contactId: string, sinceIso: string): Promise<boolean>;
  /** Save the conversation's data; false when it changed meanwhile (the guest wrote, or another run took this alert). */
  claim(row: WaitingAlert, expectedTries: number, next: BotSession["data"]): Promise<boolean>;
  send(row: WaitingAlert, body: string): Promise<SendResult>;
  now(): Date;
  log?(line: string): void;
}

/** Send the alert again for guests nobody has answered. Stops when the time budget is used; the next run carries on. */
export async function repeatStaffAlerts(deps: AlertDeps, budgetMs = 15_000): Promise<{ repeated: number }> {
  const started = deps.now().getTime();
  let repeated = 0;
  for (const row of await deps.waiting(new Date(started - ALERT_REPEAT_MINUTES * 60_000).toISOString())) {
    const now = deps.now();
    if (now.getTime() - started > budgetMs) break;
    const alert = row.data.alert;
    if (!alert) continue;
    try {
      const action = alertAction(alert, await deps.answered(row.contactId, alert.at), now.getTime());
      if (action === "wait") continue;
      if (action === "stop") {
        await deps.claim(row, alert.tries, { ...row.data, alert: undefined });
        continue;
      }
      // Claimed before sending, so two runs can't both send it.
      const next = { ...alert, at: now.toISOString(), tries: alert.tries + 1 };
      if (!(await deps.claim(row, alert.tries, { ...row.data, alert: next }))) continue;
      const r = await deps.send(row, `Still waiting (alert ${next.tries}): ${alert.text}`).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }) as SendResult);
      if (!r.error) repeated += 1;
      else {
        deps.log?.(`alert repeat: ${r.error}`);
        // Not delivered, so it doesn't count towards the limit. Tried again in 10 minutes.
        await deps.claim(row, next.tries, { ...row.data, alert: { ...next, tries: alert.tries } });
      }
    } catch (error) {
      deps.log?.(`alert ${row.contactId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { repeated };
}
