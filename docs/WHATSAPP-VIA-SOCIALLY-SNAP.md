# ABS WhatsApp: only through the Socially Snap developer API

Decision (Shoaib, 2026-12-02): ABS is an ordinary Socially Snap client. Every WhatsApp number in ABS
is connected in Socially Snap; ABS holds only `SOCIALLYSNAP_API_KEY_LIVE` + `SOCIALLYSNAP_WEBHOOK_SECRET`
(and `WHATSAPP_VIA_SOCIALLY_SNAP=live`). No Meta tokens, no vault WhatsApp entry. Features stay the same.

## Gap check (2026-12-02)

Numbers: `…0998` is already via Socially Snap; `…6858` still has its own Meta token (encrypted with the
old vault key, so it is broken anyway).

| ABS feature | Through Socially Snap today | Note |
|---|---|---|
| Send text, interactive (inbox, auto replies, booking bot) | ✅ `POST /v1/messages` | `lib/whatsapp/index.ts` sendText / sendInteractive |
| Templates: list, create, delete, send | ✅ `/v1/templates`, `/v1/messages` | `lib/whatsapp/templates.ts` |
| Broadcasts | ✅ (only in `live` mode) | `lib/whatsapp/broadcasts.ts` |
| Inbound messages, statuses, read ticks | ✅ Socially Snap webhook → `/api/sociallysnap/events` | |
| Media in the dashboard inbox | n/a | the inbox shows text only; media goes through the MCP tools below |
| Link a number | ✅ `/v1/phone_numbers` + `linkSociallySnapNumber` | |
| MCP `wa_get_media` | ✅ for linked numbers (2026-12-02) | `/v1/media/{id}/download`; direct Meta only for an unlinked number |
| MCP `wa_send_media` | ✅ for linked numbers (2026-12-02) | `/v1/media` + `/v1/messages` |
| Embedded Signup / own-callback in ABS (`lib/whatsapp/onboarding.ts`) | ❌ direct Meta | retire: new numbers are added in Socially Snap, then linked |
| Direct-Meta fallbacks when mode is `off` (index.ts, templates.ts deliverTemplate) | n/a | dead once every number is linked; remove after the move |

Socially Snap API features ABS does not use yet (for "same access"): business profile (+photo),
WhatsApp Flows, groups, calls + call permissions + calling settings, blocked users, analytics
(messages, pricing, templates), QR codes, marketing messages, commerce settings.

## Order of work

1. Env on Hostinger: `SOCIALLYSNAP_API_KEY_LIVE`, `SOCIALLYSNAP_WEBHOOK_SECRET`, `WHATSAPP_VIA_SOCIALLY_SNAP=live`.
2. ~~Fix the two MCP media tools to go through Socially Snap.~~ Done 2026-12-02.
3. ~~Move `…6858` into Socially Snap.~~ Done 2026-12-02: it was already connected there; ABS row marked via_socially_snap.
4. ~~Remove ABS Embedded Signup and the direct-Meta fallbacks.~~ Done 2026-12-02 (sends, templates, MCP media, Numbers page). Kept: `app/api/whatsapp/webhook` (ABS own Meta app webhook, forwards to Socially Snap) until Meta no longer posts there.
5. Expose the extra Socially Snap features. MCP: done 2026-12-02 as one tool, `wa_platform_request` (allowlisted /v1 paths, number added as `from`, writes need confirm). Dashboard pages: later, one by one.
