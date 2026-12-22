// Turns a bot message into what WhatsApp accepts, within its limits, and into the plain text we store in the inbox.
// WhatsApp limits: a button's title is at most 20 characters and there are at most 3; a list shows at most 10 rows
// (title 24, description 72, the "open the list" button 20); the body is at most 1024 characters and the footer 60.
// Photo cards: 2 to 10, all with the same number of buttons, up to 160 characters each.

import type { BotMessage, ListRow } from "./common";
import { FORM_SCREEN } from "./form";

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export type InteractivePayload = Record<string, unknown>;

const reply = (b: { id: string; title: string }) => ({ id: clip(b.id, 256), title: clip(b.title, 20) });
const footer = (s?: string) => (s ? { footer: { text: clip(s, 60) } } : {});
const listRow = (r: ListRow) => ({ id: clip(r.id, 200), title: clip(r.title, 24), ...(r.description ? { description: clip(r.description, 72) } : {}) });

/** null for what is not an interactive message: plain text and a map pin. */
export function toInteractive(m: BotMessage): InteractivePayload | null {
  if (m.type === "text" || m.type === "location") return null;
  if (m.type === "buttons") {
    return {
      type: "button",
      ...(m.image ? { header: { type: "image", image: { link: m.image } } } : {}),
      body: { text: clip(m.body, 1024) },
      ...footer(m.footer),
      action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: reply(b) })) },
    };
  }
  if (m.type === "cards") {
    return {
      type: "carousel",
      body: { text: clip(m.body, 1024) },
      action: {
        cards: m.cards.slice(0, 10).map((c, i) => ({
          card_index: i,
          type: "cta_url", // Meta's name for every card, also one with reply buttons
          header: { type: "image", image: { link: c.image } },
          ...(c.body ? { body: { text: clip(c.body, 160) } } : {}),
          action: { buttons: c.buttons.map((b) => ({ type: "quick_reply", quick_reply: reply(b) })) },
        })),
      },
    };
  }
  if (m.type === "form") {
    return {
      type: "flow",
      body: { text: clip(m.body, 1024) },
      ...footer(m.footer),
      action: {
        name: "flow",
        parameters: {
          flow_message_version: "3",
          flow_token: "booking",
          flow_id: m.form.id,
          flow_cta: clip(m.button, 20),
          ...(m.form.draft ? { mode: "draft" } : {}),
          flow_action: "navigate",
          flow_action_payload: { screen: FORM_SCREEN, data: m.data },
        },
      },
    };
  }
  const more = (m.more ?? []).slice(0, 9);
  return {
    type: "list",
    body: { text: clip(m.body, 1024) },
    ...footer(m.footer),
    action: {
      button: clip(m.button, 20),
      sections: [
        {
          title: "Options",
          rows: m.rows.slice(0, 10 - more.length).map(listRow),
        },
        ...(more.length ? [{ title: "Something else", rows: more.map(listRow) }] : []),
      ],
    },
  };
}

/** What staff read in the inbox, and what is sent when buttons can't be used. */
export function plainText(m: BotMessage): string {
  if (m.type === "text" || m.type === "location") return m.body;
  if (m.type === "form") return `${m.plain}${m.footer ? `\n\n${m.footer}` : ""}`;
  if (m.type === "cards") {
    const bodies = m.cards.flatMap((c) => c.body ?? []);
    const room = (bodies[0] ?? m.body).split("\n")[0].replace(/\*/g, "");
    return `${m.body}\n\n${bodies.map((b) => `• ${b.replace(/\n/g, ": ")}\n`).join("")}${bodies.length ? "\n" : ""}To book or see photos, write the room's name, like “book ${room}” or “${room} photos”.`;
  }
  const hint = m.footer ? `\n\n${m.footer}` : "";
  if (m.type === "buttons") return `${m.body}\n\n${m.buttons.map((b) => `• ${b.title}`).join("\n")}${hint}`;
  return `${m.body}\n\n${[...m.rows, ...(m.more ?? [])].map((r, i) => `${i + 1}. ${r.title}${r.description ? ` (${r.description})` : ""}`).join("\n")}${hint}`;
}
