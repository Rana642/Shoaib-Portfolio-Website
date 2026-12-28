import { after } from "next/server";
import { handleSociallySnapEvent } from "@/lib/socially-snap/inbound";
import { ingestWebhook, type GuestMessage } from "@/lib/whatsapp";
import { runBookingBot } from "@/lib/whatsapp/booking-bot/runner";
import { runCodAnswers } from "@/lib/whatsapp/cod-confirm";
import { forwardToN8n } from "@/lib/whatsapp/n8n-bridge";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Receiver for Socially Snap's signed events (docs/specs/phase-5-cutover.md in the platform repo).
 * With WHATSAPP_VIA_SOCIALLY_SNAP=live the event is stored in the inbox like a Meta delivery;
 * in any other mode it is only logged (event type and counts, never what a person wrote).
 * Separate from /api/whatsapp/webhook, Meta's own callback.
 */
export async function POST(request: Request) {
  const guest: GuestMessage[] = [];
  const result = await handleSociallySnapEvent(await request.text(), request.headers.get("x-sociallysnap-signature"), {
    env: process.env,
    // The value is Meta's own, passed on whole and signed by the platform; ingestWebhook reads it defensively.
    ingest: (payload) => ingestWebhook(payload as Parameters<typeof ingestWebhook>[0], { fromPlatform: true, onGuestMessage: (m) => guest.push(m) }),
    log: (line, data) => console.log("[sociallysnap-events]", line, JSON.stringify(data)),
  });
  // The booking bot answers after the event has been acknowledged, and only when the event was stored (off for every
  // number until its settings are saved). A number with an n8n bot is answered there instead.
  if (guest.length && result.status >= 200 && result.status < 300) after(() => Promise.all([runBookingBot(guest), forwardToN8n(guest), runCodAnswers(guest)]));
  return Response.json(result.body, { status: result.status });
}
