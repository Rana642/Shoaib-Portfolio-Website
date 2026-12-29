import "server-only";
import { db } from "../dashboard/db";
import { sociallySnapMode, unattendedSendingAllowed } from "../socially-snap/client";
import { sendText } from "./index";
import { isButtonPress } from "./words";

/**
 * WhatsApp automation (phase 4) — run every minute by pg_cron
 * ('whatsapp-auto' → /api/whatsapp/automation). Per number, all OFF until
 * Shoaib writes a message and switches it on:
 *  - instant: the guest wrote and nobody answered within `delayMin` → reply
 *  - afterHours: same, but in the night window (PKT) → its own text, sooner
 *  - followUp: we answered, the guest went quiet for `afterHours` hours →
 *    one nudge, only inside the free 24h window
 *  - optIn: once per guest, `delayMin` minutes after the team answered, inside the
 *    24h window: asks if they want offers; a YES (see index.ts) records the consent
 * Never talks over staff: any reply from the phone app or dashboard after the
 * guest's message cancels the instant reply. At most one auto reply per chat
 * per 12 h, and one follow-up per guest message. Booked / not-booked chats
 * are left alone, and so is a guest who sent STOP. An Intervened chat (staff
 * took over in the live chat) gets no instant/after-hours reply until it is
 * Resolved; the follow-up nudge still runs — it follows up staff's own answer.
 */

export type Automation = {
  instant?: { on?: boolean; delayMin?: number; text?: string };
  afterHours?: { on?: boolean; from?: string; to?: string; text?: string };
  followUp?: { on?: boolean; afterHours?: number; text?: string };
  /** The one-time "want offers on WhatsApp? reply YES" question, asked once after the team has answered. */
  optIn?: { on?: boolean; delayMin?: number; text?: string };
};

const HOUR = 3600 * 1000;
const WINDOW = 23.5 * HOUR; // stay safely inside Meta's 24h service window

/** Is this moment inside "from"–"to" (HH:MM, PKT)? Handles windows past midnight. */
export function inNightWindow(at: Date, from = "23:00", to = "08:00") {
  const pkt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit", hour12: false }).format(at);
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const t = m(pkt);
  return m(from) <= m(to) ? t >= m(from) && t < m(to) : t >= m(from) || t < m(to);
}

/** {name} → the guest's first name (or nothing). */
const render = (text: string, name: string | null) =>
  text.replace(/\{name\}/gi, (name ?? "").trim().split(/\s+/)[0] ?? "").replace(/\s+([,.!?])/g, "$1").trim();

export async function runAutomation(now = new Date()) {
  // Socially Snap test mode (or a bad setting): leave the one-shot flags alone, nothing real would be sent.
  if (!unattendedSendingAllowed()) return [];
  const { data: accounts } = await db.from("wa_accounts").select("id, automation, via_socially_snap");
  const sent: { contact: string; kind: string; error?: string }[] = [];

  for (const acc of accounts ?? []) {
    // A linked number can only send through Socially Snap; skipping keeps each guest's one-shot reply unspent.
    if (acc.via_socially_snap && sociallySnapMode() !== "live") continue;
    const a = (acc.automation ?? {}) as Automation;
    const instantOn = !!(a.instant?.on && a.instant.text?.trim());
    const nightOn = !!(a.afterHours?.on && a.afterHours.text?.trim());
    const followOn = !!(a.followUp?.on && a.followUp.text?.trim());
    const optInOn = !!(a.optIn?.on && a.optIn.text?.trim());
    if (!instantOn && !nightOn && !followOn && !optInOn) continue;

    const { data: contacts } = await db
      .from("wa_contacts")
      .select("id, name, status, last_inbound_at, auto_reply_at, follow_up_at, intervened_at, marketing_opt_in_at, optin_asked_at")
      .eq("account_id", acc.id)
      .gte("last_inbound_at", new Date(now.getTime() - WINDOW).toISOString())
      .not("status", "in", "(booked,lost)")
      .is("opted_out_at", null)
      .limit(300);
    if (!contacts?.length) continue;

    // Latest message from our side (phone app, dashboard or automation) per chat.
    const { data: outs } = await db
      .from("wa_messages")
      .select("contact_id, sent_at, via, type, pressed:raw->interactive->>type")
      .in(
        "contact_id",
        contacts.map((c) => c.id)
      )
      .eq("direction", "out")
      .neq("via", "broadcast")
      .neq("type", "reaction") // an emoji from staff is not an answer
      .gte("sent_at", new Date(now.getTime() - 2 * WINDOW).toISOString())
      .order("sent_at", { ascending: false });
    const lastOut = new Map<string, number>();
    // The last message from a person (phone app or dashboard), not an automatic one: the opt-in question waits for it.
    const lastPerson = new Map<string, number>();
    for (const o of outs ?? []) {
      if (o.via === "app" && isButtonPress(o.type as string, o.pressed as string | null)) continue; // a slip on the business phone
      const t = new Date(o.sent_at).getTime();
      if (!lastOut.has(o.contact_id)) lastOut.set(o.contact_id, t);
      if (o.via !== "auto" && !lastPerson.has(o.contact_id)) lastPerson.set(o.contact_id, t);
    }

    for (const c of contacts) {
      const inAt = new Date(c.last_inbound_at as string).getTime();
      const outAt = lastOut.get(c.id) ?? 0;
      const answered = outAt >= inAt;

      // Instant / after-hours: guest waiting, nobody answered yet.
      if (!answered && (instantOn || nightOn)) {
        if (c.intervened_at) continue;
        const recentAuto = c.auto_reply_at && now.getTime() - new Date(c.auto_reply_at).getTime() < 12 * HOUR;
        const night = nightOn && inNightWindow(new Date(inAt), a.afterHours?.from, a.afterHours?.to);
        const delay = (night ? 1 : Math.max(1, Number(a.instant?.delayMin) || 2)) * 60 * 1000;
        const text = night ? a.afterHours!.text! : instantOn ? a.instant!.text! : null;
        if (!recentAuto && text && now.getTime() - inAt >= delay) {
          const res = await sendText(c.id, render(text, c.name), "auto");
          await db.from("wa_contacts").update({ auto_reply_at: now.toISOString() }).eq("id", c.id);
          sent.push({ contact: c.id, kind: night ? "after_hours" : "instant", error: "error" in res ? res.error : undefined });
        }
        continue;
      }

      // Follow-up: we answered, the guest went quiet — once per guest message.
      if (answered && followOn) {
        const waitMs = Math.max(1, Number(a.followUp?.afterHours) || 3) * HOUR;
        const alreadyNudged = c.follow_up_at && new Date(c.follow_up_at).getTime() >= inAt;
        if (!alreadyNudged && now.getTime() - outAt >= waitMs && now.getTime() - inAt < WINDOW) {
          const res = await sendText(c.id, render(a.followUp!.text!, c.name), "auto");
          await db.from("wa_contacts").update({ follow_up_at: now.toISOString() }).eq("id", c.id);
          sent.push({ contact: c.id, kind: "follow_up", error: "error" in res ? res.error : undefined });
        }
      }

      // Opt-in question: once per guest, after a person on the team has answered (not just an auto reply), never to a
      // guest who already agreed. The once-only flag is spent only when the question really went out.
      const personAt = lastPerson.get(c.id) ?? 0;
      if (optInOn && personAt >= inAt && !c.marketing_opt_in_at && !c.optin_asked_at) {
        const waitMs = Math.max(5, Number(a.optIn?.delayMin) || 30) * 60 * 1000;
        if (now.getTime() - personAt >= waitMs && now.getTime() - inAt < WINDOW) {
          const res = await sendText(c.id, render(a.optIn!.text!, c.name), "auto", { kind: "optin_prompt" });
          if (!("error" in res)) await db.from("wa_contacts").update({ optin_asked_at: now.toISOString() }).eq("id", c.id);
          sent.push({ contact: c.id, kind: "opt_in", error: "error" in res ? res.error : undefined });
        }
      }
    }
  }
  return sent;
}
