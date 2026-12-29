import "server-only";
import { db } from "../../dashboard/db";
import { decryptField } from "../../api-vault-crypto";
import { optInQuestionOpen, sendInteractive, sendLocation, sendText, updateChat, type GuestMessage } from "../index";
import { clientFromEnv } from "../../socially-snap/client";
import { remember } from "./cache";
import { hotelCanRunBot, KB_ANSWERS_DOC, KB_NAP_DOC, parseBotSettings, photosFromKb, pinFromNap, topicsFromKb } from "./config";
import type { BotConfig, BotSession, HotelApi } from "./engine";
import { findForm, type BookingForm } from "./form";
import { makeHotelApi } from "./hotel-api";
import { holdAction } from "./input";
import { isButtonPress } from "../words";
import { KB_DEALS_DOC, KB_RATES_DOC, KB_ROOMS_DOC, quoteFromKb, ratesFromKb } from "./kb-rates";
import { fromEmail, isResendConfigured, resend } from "../../resend";
import { processGuestMessage, repeatStaffAlerts, type ContactRow, type RunnerDeps, type StoredSession } from "./orchestrator";

/**
 * The booking bot's connection to the real world: database, WhatsApp and the hotel's booking API.
 * runBookingBot() is called after a webhook has been answered (see the two webhook routes), sweepBookingBots() every
 * minute from the existing WhatsApp cron. Everything here is best effort: a failure is logged and never reaches the
 * guest as a broken reply or the webhook as an error.
 */

const appBase = () => (process.env.NEXT_PUBLIC_SITE_URL || "https://adsbyshoaib.com").replace(/\/$/, "");
const log = (line: string) => console.error("[booking-bot]", line);

type AccountRow = { id: string; phone_number_id: string; project_id: string | null; booking_bot: unknown };

/** The hotel's connection and knowledge base docs: a change there reaches guests within minutes. The bot's own settings are read every time. */
const bookingSource = remember<{ kind: string; key_enc: string; site_url: string | null } | null>({ freshMs: 60_000, staleMs: 5 * 60_000, keep: (s) => !!s });
const kbDocs = remember<string | undefined>({ freshMs: 60_000, staleMs: 5 * 60_000, keep: (d) => !!d });

/** The bot's settings and hotel API for one number, or null when the bot is off / the number has no hotel connected that can run it. */
async function loadAccount(accountId: string): Promise<{ config: BotConfig; api: HotelApi } | null> {
  const { data } = await db.from("wa_accounts").select("id, phone_number_id, project_id, booking_bot").eq("id", accountId).maybeSingle();
  const a = data as AccountRow | null;
  if (!a?.project_id) return null;
  const parsed = parseBotSettings(a.booking_bot);
  if (!parsed.ok) return null;
  const project = a.project_id;
  const draft = !!parsed.config.testNumbers;
  const staffBooks = parsed.config.staffBooks === true;
  const [src, doc, nap, rooms, rates, deals, form] = await Promise.all([
    bookingSource(project, async () => (await db.from("project_booking_sources").select("kind, key_enc, site_url").eq("project_id", project).maybeSingle()).data),
    staffBooks ? kbDoc(project, KB_ANSWERS_DOC) : undefined,
    staffBooks ? kbDoc(project, KB_NAP_DOC) : undefined,
    staffBooks ? kbDoc(project, KB_ROOMS_DOC) : undefined,
    staffBooks ? kbDoc(project, KB_RATES_DOC) : undefined,
    staffBooks ? kbDoc(project, KB_DEALS_DOC) : undefined,
    staffBooks ? bookingForm(a.phone_number_id, draft) : null,
  ]);
  if (!src?.site_url || !hotelCanRunBot(src.kind, staffBooks)) return null;
  const live = makeHotelApi({ url: `${String(src.site_url).replace(/\/$/, "")}/api/bot/booking`, key: decryptField(src.key_enc) });
  if (!staffBooks) return { config: parsed.config, api: live };
  const pin = pinFromNap(nap);
  const photos = photosFromKb(doc, { draft });
  const kb = ratesFromKb({ rooms, rates, deals }, log);
  if (!kb) log("knowledge base: no room rates the bot may quote, so staff give the price");
  // The website is only asked whether this guest already has a booking.
  const api: HotelApi = { ...live, quote: quoteFromKb(kb, [...new Set(photos.photos.map((p) => p.room))], () => new Date()) };
  return { config: { ...parsed.config, ...(pin ? { pin } : {}), info: topicsFromKb(doc, { draft }), ...photos, ...(form ? { form } : {}) }, api };
}

/** This hotel's approved answers (in a test the draft ones too), as the knowledge base says them now (a few minutes old at most). */
export const kbTopics = async (projectId: string, opts: { draft?: boolean } = {}) => topicsFromKb(await kbDoc(projectId, KB_ANSWERS_DOC), opts);

const kbDoc = (projectId: string, doc: { docType: string; slug: string }) => kbDocs(`${projectId}:${doc.docType}:${doc.slug}`, () => readKbDoc(projectId, doc));

async function readKbDoc(projectId: string, doc: { docType: string; slug: string }): Promise<string | undefined> {
  const { data, error } = await db.from("project_knowledge_docs").select("content").eq("project_id", projectId).eq("doc_type", doc.docType).eq("slug", doc.slug).maybeSingle();
  if (error) log(`knowledge base: ${error.code ?? error.message}`);
  return data?.content as string | undefined;
}

const FORM_CACHE_MS = 10 * 60_000;
const forms = new Map<string, { at: number; form: BookingForm | null }>();

/**
 * The booking form on this number's WhatsApp account, found by its name. A draft form only opens for a test. Without a form,
 * or when WhatsApp can't be asked, the guest writes the details instead.
 */
async function bookingForm(phoneNumberId: string, draft: boolean): Promise<BookingForm | null> {
  const key = `${phoneNumberId}:${draft}`;
  const known = forms.get(key);
  if (known && Date.now() - known.at < FORM_CACHE_MS) return known.form;
  const client = clientFromEnv();
  if ("failure" in client) return null;
  const r = await client.request("GET", "/v1/flows", { query: { from: phoneNumberId } }).catch(() => null);
  if (!r?.ok) {
    log("booking form: the list of forms could not be read");
    return known?.form ?? null;
  }
  const form = findForm(r.body, draft);
  forms.set(key, { at: Date.now(), form });
  return form;
}

async function loadContact(contactId: string): Promise<ContactRow | null> {
  const { data } = await db
    .from("wa_contacts")
    .select("id, wa_id, name, ref_source, ref_code, opted_out_at, intervened_at, resolved_at")
    .eq("id", contactId)
    .maybeSingle();
  return (data as ContactRow | null) ?? null;
}

async function loadSession(contactId: string): Promise<StoredSession | null> {
  const { data, error } = await db.from("wa_bot_sessions").select("step, data, strikes, hold_until, last_wamid, updated_at").eq("contact_id", contactId).maybeSingle();
  // A missing table (migration not run) must stop the bot, not let it answer without remembering anything.
  if (error) throw new Error(`session store unavailable: ${error.code ?? error.message}`);
  if (!data) return null;
  return {
    session: { step: data.step, data: data.data ?? {}, strikes: data.strikes ?? 0, holdUntil: data.hold_until ?? null } as BotSession,
    lastWamid: (data.last_wamid as string | null) ?? null,
    updatedAt: data.updated_at as string,
  };
}

async function saveSession(contactId: string, accountId: string, s: BotSession, wamid: string | null) {
  const ref = s.data.bookingRef ?? null;
  const { error } = await db.from("wa_bot_sessions").upsert(
    {
      contact_id: contactId,
      account_id: accountId,
      step: s.step,
      data: s.data,
      strikes: s.strikes,
      hold_until: s.holdUntil ?? null,
      ...(ref ? { booking_ref: ref } : {}),
      ...(wamid ? { last_wamid: wamid } : {}),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "contact_id" }
  );
  if (error) throw new Error(`session not saved: ${error.code ?? error.message}`);
}

/**
 * Messages a person typed (an emoji reaction or a pressed button is not one): sent from the phone app or the inbox since then, and not a canned text. A text that went to 5 or
 * more different guests word for word is canned (the app's greeting, a saved quick reply).
 */
export async function personWroteSince(contactId: string, since: string): Promise<boolean> {
  const { data } = await db.from("wa_messages").select("body, via, type, pressed:raw->interactive->>type").eq("contact_id", contactId).eq("direction", "out").in("via", ["app", "api"]).neq("type", "reaction").gte("sent_at", since).order("sent_at", { ascending: false }).limit(10);
  const typed = (data ?? []).filter((msg) => !isButtonPress(msg.type as string, msg.pressed as string | null)).map((msg) => ({ via: msg.via as string, body: (msg.body as string | null)?.trim() }));
  if (typed.some((msg) => !msg.body)) return true; // a photo or voice note from staff
  const byPerson = await Promise.all(typed.map(async (msg) => {
    const { data: same } = await db.from("wa_messages").select("contact_id").eq("direction", "out").eq("via", msg.via).eq("body", msg.body!).limit(8);
    return new Set((same ?? []).map((r) => r.contact_id)).size < 5;
  }));
  return byPerson.some(Boolean);
}

/** The alert email: the guest's answers, and a link that opens their chat on the reception phone. */
async function alertStaff(contactId: string, config: BotConfig, body: string): Promise<{ ok?: true; error?: string }> {
  if (!config.alertEmail) return { ok: true };
  if (!isResendConfigured) return { error: "email is not set up" };
  const { data } = await db.from("wa_contacts").select("wa_id").eq("id", contactId).maybeSingle();
  const [subject] = body.split("\n");
  const { error } = await resend.emails.send({
    from: fromEmail,
    to: config.alertEmail,
    subject: `${config.hotelName}: ${subject}`.slice(0, 200),
    text: `${body}\n\nOpen the chat: https://wa.me/${String(data?.wa_id ?? "").replace(/\D/g, "")}\n\nPlease answer the guest in this hotel's WhatsApp. The alert is repeated until someone does.`,
  });
  return error ? { error: error.message } : { ok: true };
}

const realDeps = (): RunnerDeps => ({
  account: async (id) => {
    const a = await loadAccount(id);
    return a ? { config: a.config, api: a.api } : null;
  },
  contact: loadContact,
  loadSession,
  saveSession: (contactId, accountId, s, wamid) => saveSession(contactId, accountId, s, wamid),
  optInOpen: optInQuestionOpen,
  staffIsChatting: personWroteSince,
  sendText: async (contactId, body, ms) => {
    const r = await sendText(contactId, body, "auto", { kind: "booking_bot", ms });
    return "error" in r ? { error: r.error } : { ok: true };
  },
  sendInteractive: async (contactId, interactive, summary, ms) => {
    const r = await sendInteractive(contactId, interactive, summary, { kind: "booking_bot", ms });
    return "error" in r ? { error: r.error } : { ok: true };
  },
  sendLocation: async (contactId, pin, summary, ms) => {
    const r = await sendLocation(contactId, pin, summary, { kind: "booking_bot", ms });
    return "error" in r ? { error: r.error, ...("mayHaveSent" in r ? { mayHaveSent: r.mayHaveSent } : {}) } : { ok: true };
  },
  recordBooking: async (contactId, created) => {
    // The chat shows as Booked with the hotel's own ref, so the "Booked chat → Purchase" hook skips it (the hotel's booking
    // flow already sent its Purchase).
    await db
      .from("wa_contacts")
      .update({
        status: "booked",
        booking: { room: created.roomName, check_in: created.checkIn, nights: created.nights, amount: created.total, hotel_ref: created.bookingRef, booked_at: new Date().toISOString(), via: "whatsapp_bot" },
      })
      .eq("id", contactId);
  },
  handoff: async (contactId) => {
    await updateChat(contactId, { handoff: "intervene" });
  },
  alertStaff,
  tag: async (contactId, tags) => {
    const { data } = await db.from("wa_contacts").select("tags").eq("id", contactId).maybeSingle();
    const now = (data?.tags as string[] | null) ?? [];
    const r = await updateChat(contactId, { tags: [...now.filter((t) => t !== tags.remove && t !== tags.add), tags.add] });
    if ("error" in r) throw new Error(r.error);
  },
  now: () => new Date(),
  receiptLinkFor: (contactId) => `${appBase()}/dashboard/whatsapp?chat=${contactId}`,
  log,
});

/** Answer the guest messages a webhook just stored. Messages of one chat are handled in order. */
export async function runBookingBot(messages: GuestMessage[]): Promise<void> {
  const deps = realDeps();
  for (const m of messages) {
    try {
      await processGuestMessage(m, deps);
    } catch (error) {
      log(`message failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

type SessionRow = { contact_id: string; account_id: string; step: string; data: BotSession["data"]; hold_until: string | null; booking_ref: string; reminded_at: string | null };

/**
 * Every minute: one reminder when the room hold is nearly over, release it when it is over, and (every 5 minutes) tell
 * guests whose booking staff have confirmed - whether staff did it in the hotel admin or in the portal.
 */
export async function sweepBookingBots(now: Date = new Date()): Promise<{ released: number; reminded: number; confirmed: number }> {
  const out = { released: 0, reminded: 0, confirmed: 0 };
  const since = new Date(now.getTime() - 3 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await db
    .from("wa_bot_sessions")
    .select("contact_id, account_id, step, data, hold_until, booking_ref, reminded_at")
    .in("step", ["await_receipt", "done"])
    .not("booking_ref", "is", null)
    .is("confirmed_notified_at", null)
    .gt("updated_at", since)
    .limit(50);
  if (error) {
    log(`sweep: ${error.code ?? error.message}`);
    return out;
  }
  const checkConfirmed = now.getMinutes() % 5 === 0;
  const accounts = new Map<string, Awaited<ReturnType<typeof loadAccount>>>();
  for (const row of (data ?? []) as SessionRow[]) {
    try {
      if (!accounts.has(row.account_id)) accounts.set(row.account_id, await loadAccount(row.account_id));
      const acct = accounts.get(row.account_id);
      if (!acct) continue;
      const contact = await loadContact(row.contact_id);
      if (!contact) continue;
      const ref = row.booking_ref;

      if (row.step === "await_receipt") {
        const action = holdAction({ holdUntil: row.hold_until, remindedAt: row.reminded_at }, now.getTime(), acct.config.holdMinutes);
        if (action === "release") {
          const r = await acct.api.cancel(ref, contact.wa_id);
          if (r.ok) {
            out.released += 1;
            await db.from("wa_bot_sessions").update({ step: "done", hold_until: null, updated_at: now.toISOString() }).eq("contact_id", row.contact_id);
            await sendText(row.contact_id, `Your hold on booking ${ref} has ended and the room was released. Message us any time to book again.`, "auto", { kind: "booking_bot" });
            // The chat is no longer "Booked" because of this hold.
            const { data: c } = await db.from("wa_contacts").select("booking").eq("id", row.contact_id).maybeSingle();
            if ((c?.booking as { hotel_ref?: string } | null)?.hotel_ref === ref) await db.from("wa_contacts").update({ status: "replied", booking: null }).eq("id", row.contact_id);
          }
          continue;
        }
        if (action === "remind") {
          await sendText(row.contact_id, `Reminder: your room for booking ${ref} is held for a little longer. Please send the payment receipt photo here to confirm it.`, "auto", { kind: "booking_bot" });
          await db.from("wa_bot_sessions").update({ reminded_at: now.toISOString() }).eq("contact_id", row.contact_id);
          out.reminded += 1;
        }
      }

      if (checkConfirmed) {
        const found = await acct.api.lookup(contact.wa_id, ref);
        const mine = found.ok ? found.bookings.find((b) => b.bookingRef === ref) : null;
        if (mine?.status === "confirmed" || mine?.status === "checked_in") {
          const sent = await sendText(row.contact_id, `Good news: your booking ${ref} is confirmed. We look forward to welcoming you at ${acct.config.hotelName}.`, "auto", { kind: "booking_bot" });
          // If the 24-hour window is closed the message can't go out as free text; try again next time until the session is 3 days old.
          if (!("error" in sent)) {
            await db.from("wa_bot_sessions").update({ confirmed_notified_at: now.toISOString(), step: "done", hold_until: null }).eq("contact_id", row.contact_id);
            out.confirmed += 1;
          }
        }
      }
    } catch (error) {
      log(`sweep ${row.contact_id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return out;
}

/**
 * Every minute: a guest who was handed to staff and has had no answer from a person for 10 minutes is announced again, up
 * to 3 alerts in all.
 */
export async function sweepStaffAlerts(): Promise<{ repeated: number }> {
  return repeatStaffAlerts({
    waiting: async (olderThan) => {
      const { data, error } = await db
        .from("wa_bot_sessions")
        .select("contact_id, account_id, data, updated_at")
        .lte("data->alert->>at", olderThan)
        .gt("updated_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString())
        .order("data->alert->>at", { ascending: true })
        .limit(50);
      if (error) throw new Error(`alerts: ${error.code ?? error.message}`);
      return (data ?? []).map((r) => ({ contactId: r.contact_id as string, accountId: r.account_id as string, data: r.data as BotSession["data"], updatedAt: r.updated_at as string }));
    },
    answered: async (contactId, since) => {
      const contact = await loadContact(contactId);
      if (!contact || (contact.resolved_at && new Date(contact.resolved_at) > new Date(since))) return true;
      return personWroteSince(contactId, since);
    },
    claim: async (row, tries, next) => {
      const { data, error } = await db.from("wa_bot_sessions").update({ data: next }).eq("contact_id", row.contactId).eq("updated_at", row.updatedAt).eq("data->alert->>tries", String(tries)).select("contact_id");
      if (error) throw new Error(error.message);
      return !!data?.length;
    },
    send: async (row, body) => {
      const acct = await loadAccount(row.accountId);
      return acct ? alertStaff(row.contactId, acct.config, body) : { ok: true };
    },
    now: () => new Date(),
    log,
  });
}
