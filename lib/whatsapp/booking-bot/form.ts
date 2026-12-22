// The booking form a guest fills in inside the chat (a WhatsApp Flow): dates, guests, name and email in one go.
// The form has no server of its own. Everything it needs is sent with the message, and the answers come back as a normal
// guest message (interactive.nfm_reply). Prices and free rooms are never in it: the bot asks the hotel after it is sent.
//
// Each hotel's WhatsApp account holds its own copy, found by its name (see runner.ts). To change the form: change it here,
// give it a new name (a published form can't be edited), and create it in each account: `npx tsx scripts/booking-form.ts`
// prints what to send to POST /v1/flows.

import { addDays, nightsBetween, parseEmail, parseName, todayKarachi, validDate } from "./parse";

export const FORM_NAME = "hotel_booking_form_v1";
export const FORM_SCREEN = "BOOKING";
export const MAX_NIGHTS = 30;

export type BookingForm = { id: string; draft: boolean };
export type FormAnswers = { checkIn: string; nights: number; adults: number; children: number; guestName: string; guestEmail?: string };

const options = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: String(from + i), title: String(from + i) }));
const text = (example: string) => ({ type: "string", __example__: example });

export function bookingFormJson() {
  return {
    version: "7.3",
    screens: [
      {
        id: FORM_SCREEN,
        title: "Book a room",
        terminal: true,
        success: true,
        data: { min_date: text("2026-12-22"), max_date: text("2027-12-22"), adults: text("2"), children: text("0"), name: text("Ali Khan"), email: text("") },
        layout: {
          type: "SingleColumnLayout",
          children: [
            { type: "TextBody", text: "Next you will see the free rooms with their prices." },
            {
              type: "CalendarPicker",
              name: "stay",
              mode: "range",
              label: { "start-date": "Check-in", "end-date": "Check-out" },
              required: { "start-date": true, "end-date": true },
              "min-date": "${data.min_date}",
              "max-date": "${data.max_date}",
              "min-days": 1,
              "max-days": MAX_NIGHTS,
            },
            { type: "Dropdown", name: "adults", label: "Adults", required: true, "data-source": options(1, 8), "init-value": "${data.adults}" },
            { type: "Dropdown", name: "children", label: "Children", required: true, "data-source": options(0, 6), "init-value": "${data.children}" },
            { type: "TextInput", name: "name", label: "Full name", "input-type": "text", required: true, "min-chars": 2, "max-chars": 60, "init-value": "${data.name}" },
            { type: "TextInput", name: "email", label: "Email (optional)", "input-type": "email", required: false, "helper-text": "For your booking confirmation", "init-value": "${data.email}" },
            {
              type: "Footer",
              label: "See free rooms",
              "on-click-action": {
                name: "complete",
                payload: { form: FORM_NAME, stay: "${form.stay}", adults: "${form.adults}", children: "${form.children}", name: "${form.name}", email: "${form.email}" },
              },
            },
          ],
        },
      },
    ],
  };
}

/** What the form opens with: only dates that can be booked, and what the guest has already told us. */
export function formData(known: { adults?: number; children?: number; guestName?: string; guestEmail?: string }, now: Date): Record<string, string> {
  const today = todayKarachi(now);
  return {
    min_date: today,
    max_date: addDays(today, 365),
    adults: String(known.adults ?? 2),
    children: String(known.children ?? 0),
    name: known.guestName ?? "",
    email: known.guestEmail ?? "",
  };
}

/** The answers of a filled-in form (`response_json`), or null when it is not our form or an answer can't be right. */
export function readForm(responseJson: unknown, now: Date): FormAnswers | null {
  let raw: Record<string, unknown>;
  try {
    raw = (typeof responseJson === "string" ? JSON.parse(responseJson) : responseJson) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || raw.form !== FORM_NAME) return null;
  const stay = (raw.stay ?? {}) as { "start-date"?: unknown; "end-date"?: unknown };
  const [from, to] = [stay["start-date"], stay["end-date"]].map((d) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && validDate(+d.slice(0, 4), +d.slice(5, 7), +d.slice(8)) ? d : ""));
  const today = todayKarachi(now);
  if (!from || !to || from < today || from > addDays(today, 365)) return null;
  const nights = nightsBetween(from, to);
  const adults = Number(raw.adults);
  const children = Number(raw.children);
  const guestName = typeof raw.name === "string" ? parseName(raw.name) : null;
  if (!(nights >= 1 && nights <= MAX_NIGHTS) || !(Number.isInteger(adults) && adults >= 1 && adults <= 8) || !(Number.isInteger(children) && children >= 0 && children <= 6) || !guestName) return null;
  const guestEmail = typeof raw.email === "string" ? parseEmail(raw.email) : null;
  return { checkIn: from, nights, adults, children, guestName, ...(guestEmail ? { guestEmail } : {}) };
}

/** Our form in WhatsApp's list of forms: the published one, or (for a test) the draft. */
export function findForm(list: unknown, allowDraft: boolean): BookingForm | null {
  const data = (list as { data?: unknown } | null)?.data;
  const ours = (Array.isArray(data) ? data : []).filter((f): f is { id: string; status: string } => f?.name === FORM_NAME && typeof f.id === "string");
  const live = ours.find((f) => f.status === "PUBLISHED");
  if (live) return { id: live.id, draft: false };
  const draft = allowDraft ? ours.find((f) => f.status === "DRAFT") : undefined;
  return draft ? { id: draft.id, draft: true } : null;
}

/** What staff read in the inbox instead of "Sent": the guest's answers in one line. */
export function formSummary(responseJson: unknown): string | null {
  try {
    const a = (typeof responseJson === "string" ? JSON.parse(responseJson) : responseJson) as Record<string, unknown> | null;
    if (a?.form !== FORM_NAME) return null;
    const stay = (a.stay ?? {}) as Record<string, unknown>;
    return `Booking form: ${[`${stay["start-date"]} to ${stay["end-date"]}`, `${a.adults} adults`, Number(a.children) ? `${a.children} children` : "", a.name, a.email].filter(Boolean).join(", ")}`.slice(0, 300);
  } catch {
    return null;
  }
}
