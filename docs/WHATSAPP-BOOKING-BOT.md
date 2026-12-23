# WhatsApp booking bot (Elegant first)

Written 17 Nov 2026. Goal: a guest who messages the hotel's WhatsApp can book and pay the advance in chat, like the website
booking form. Serious guests finish alone; staff only see paid or "talk to staff" chats. Every booking is recorded in the hotel's
own admin, so the existing Meta (CAPI) and GA4 events fire, and the dashboard source (FB / Google / direct) is filled in.

Decisions (Shoaib, 17 Nov): advance is confirmed by **receipt photo + staff one tap**; the booking lives in the **hotel admin
`bookings`**, and staff can confirm it from the hotel admin OR from the ABS portal (both already fire the same Meta/GA4 events).
Silver Sand follows once its number is connected.

## Guest flow
1. First message → greeting (existing instant auto-reply) with buttons: **Book a room · Rates · Location · Talk to staff**.
2. **Book a room**: check-in date → nights/check-out → adults/children → room (list with live rate and availability from the hotel)
   → summary (room, dates, total with tax, advance amount) → "Confirm".
3. Payment: the hotel's Easypaisa/Raast/bank details (already in use) + "send the receipt photo".
4. Receipt photo arrives → booking is created as **pending payment** (room blocked), staff get a notification.
5. Staff tap **Confirm payment** (hotel admin or portal) → booking `confirmed`, guest gets the confirmation with the booking ref.
6. Not paid within the hold time → booking released, guest gets one polite reminder before.
Anything the bot can't answer, or "Talk to staff", hands the chat to staff (existing "intervened" state).

## Where things live
- **Hotel site (Elegant)**: one small server endpoint, `POST /api/bot/booking`. `quote` returns rooms,
  prices and availability using the site's own pricing code; `create` calls the site's `createBooking` (same price, tax, deal, availability
  and room-blocking rules; `source = whatsapp`; attribution from the chat's Ref tag; receipt URL saved as the advance-payment screenshot).
  Signed like the existing portal hooks (HMAC with the site's service key, which ABS already holds encrypted), so no new secret. ABS does not insert into the hotel database itself.
- **ABS**: the conversation state (step, answers) per chat, the message templates and buttons, receipt detection, staff notification,
  and the portal "Confirm payment" action (uses the existing `setHotelBookingStatus`).
- **Meta / GA4**: same as the website, by Shoaib's design: the Purchase is sent when the booking is SUBMITTED, because the guest confirming in the chat
  is the booking intent and staff can't always confirm in time (waiting would delay the ad optimisation). A bot booking goes through the same
  `createBookingCore` -> `fireBookingSubmittedCapi` path; `action_source` is `chat`, or the ad is credited when the booking has ad attribution. Status → completed
  still fires StayCompleted + GA4 (hotel admin and portal), as the quality signal. Staff confirming the advance only changes the status and messages the guest.
- **No double Purchase with "Mark as booked"**: when the bot creates a booking, the chat's booking details get `hotel_ref` = the booking ref, so the existing
  "Booked chat → Purchase" hook (`sendWhatsAppPurchase`) skips it.

## No double booking (website form + WhatsApp)
A guest can fill the website booking form and then open WhatsApp (the website's WhatsApp message even carries `Booking Ref: HE-XXXXXX`). So:
1. When a chat starts, the bot asks the hotel endpoint (`lookup`) for this guest's upcoming pending/confirmed bookings: by the chat's phone number (last 10 digits, any
   format) and by any booking ref quoted in the first messages. If one exists the bot does NOT offer "Book a room": it shows that booking (ref, dates, status),
   and offers "Send payment receipt", "Change dates (staff)" and "Talk to staff". A second booking is only started if the guest explicitly says it is an additional room.
2. The hotel endpoint itself refuses a `create` for a phone that already has an overlapping pending/confirmed/checked-in booking (`error: duplicate`), unless
   `allowAdditional: true` was sent after that explicit choice. Back-to-back stays (check-out day = next check-in) are not a clash.
3. A ref match from another phone number shows only the ref, dates and status (it could be anyone typing a ref).

## Staff-made bookings (chat audit)
A chat where staff book by hand is picked up by the chat audit (confirm form sent, CNIC/receipt, "confirmed", room given). It creates a
"suggested booking" for staff to confirm with one tap; source comes from the chat's Ref tag or first message (FB / GA / GS / direct).
Nothing is sent to Meta until a person confirms it.

## Needs from the hotel / Shoaib
1. Elegant database: add `whatsapp` to the `booking_source` enum (one SQL line, run once).
2. (No shared secret needed: the endpoint uses the same signing key as the portal hooks.)
3. Advance amount rule (fixed % of the total, or one night) and hold time (e.g. 2 hours).
4. WhatsApp interactive messages (buttons/lists) must be allowed on the connected number; to be tested first.

## Build order
1. Hotel endpoint (`quote`, `create`) + tests, no UI. 2. ABS conversation engine (text + buttons) behind a per-number switch, off by default.
3. Receipt detection + staff Confirm payment (portal and hotel admin). 4. Chat audit → suggested bookings. 5. Test with Shoaib's own number, then switch on.

Not in this first version: online payment gateway (later, when a merchant account exists), Silver Sand, WhatsApp Flows forms.

## Status (17 Nov 2026, branch `wa-booking-bot`; Elegant branch `wa-bot`) — built and tested, NOT deployed, off everywhere
Built: conversation engine, parsers, signed hotel client, interactive messages (with a typed-answer fallback), orchestrator, webhook hooks
(Meta direct and Socially Snap, run after the webhook is answered), room-hold reminder/release and "booking confirmed" messages (in the existing
every-minute WhatsApp cron), per-number settings card (Dashboard → WhatsApp → Automation → Booking bot), and the SQL block. 82 bot tests, 164 ABS tests.
Hotel side (Elegant): `/api/bot/booking` with `lookup`, `quote`, `create` (duplicate guard), `attach_receipt`, `cancel`.

### Switch-on checklist (nothing happens until all of it is done)
1. Run the booking-bot block at the end of `supabase/dashboard-schema.sql` in the ABS Supabase (new `wa_accounts.booking_bot`, table `wa_bot_sessions`).
   Until then the bot stays off and the Automation page works exactly as before.
2. Elegant: run `supabase/migrations/2026-11-17_whatsapp_source.sql` once (without it bot bookings are saved as source "phone", nothing is lost).
3. Deploy the Elegant branch `wa-bot` and the ABS branch `wa-booking-bot` (Elegant first).
4. In the hotel's WhatsApp Business app switch OFF the Greeting message and Away message for this number (the bot greets itself), and switch off the
   ABS "Instant reply" for it. (A canned phone-app greeting no longer silences the bot, but guests would see two greetings.)
5. Dashboard → WhatsApp → Automation → pick the Elegant number → Booking bot: hotel name, advance (percent or first night), hold minutes, payment text → On → Save.
6. Test with your own number: hello → book → pay → receipt → confirm in the portal → guest gets "confirmed"; also: book on the website first, then message
   on WhatsApp (the bot must show that booking and not offer a second one).

### Known limits
- English only. A guest can change dates only by starting over or asking staff.
- The receipt link saved with the booking points to the chat in the ABS dashboard (needs a login); the photo itself stays in WhatsApp.
- Hold release and confirmation messages need the 24-hour reply window to be open (the receipt photo opens it).
- Confirmation by the hotel admin is noticed within about 5 minutes (the cron checks); from the portal also within 5 minutes.

## Staff make the bookings (22 Dec 2026, Shoaib's decision) — built and tested, NOT switched on
The bot now has two modes, chosen per number in the Booking bot card ("Who makes the booking"):
- **Staff** (the choice for all three hotels; the default for a number that has no settings yet): the bot answers questions and collects dates,
  guests, room, name and email (optional; see "The easy flow" below). Then the chat goes to staff. It never calls `create` and tells the guest the room is not booked yet.
- **The bot books by itself**: the 17 Nov flow above, unchanged. Settings saved before this choice existed stay in this mode.

What staff mode adds:
- **Alert email** (required to switch on): sent when a guest is handed over, with every answer so far and a `wa.me` link to the chat. An email, because the hotel's
  one reception phone may be the same WhatsApp number guests write to, and a number can't message itself. Repeated every 10 minutes until a
  person answers or the chat is resolved, 3 alerts at most (`sweepStaffAlerts`, in the every-minute cron). Canned texts don't count as an answer.
- **Labels** on the chat: `qualified` when all the booking details were given (the email is optional), or `not a guest` for job seekers and vendors (one polite answer with a Book a room button, no alert).
- A guest staying in the hotel now goes straight to staff. So does one the bot can't understand 3 times, and everyone when the rooms can't be loaded.
- An unfinished conversation or an old handoff is forgotten 24 hours after the guest's last message, so a returning guest is answered again (both modes).

**Answers come from the knowledge base (Shoaib, 22 Dec: the KB is the single base, every change goes there first).** In staff mode the bot reads the hotel's own
`marketing_doc` / `guest-faq-bot` live, so nothing is pasted into the card. It uses the English column of the "Ready answers" table, and only when the doc says
`Status: APPROVED`. Rows with a [placeholder], a pointer to another doc or a "hand over" note are skipped. The first 9 usable rows show in the list. `WHATSAPP-BOT-HOTEL-INFO.md` is only for the self-booking mode.

**Rooms, rates, tax and deals come from the knowledge base too (Shoaib, 23 Dec: "KB source of truth hai").** Staff mode reads the hotel's docs of type `facts`: `rooms`
(the Guests column), `rates-tax` and `deals` (`kb-rates.ts`). The hotel's website is asked only whether this guest already has a booking
(and to release a hold that the self-booking mode made before).
- Keep the tables' layout: Room | Standard | Offer (or Room | Rate), Deal | Discount | Condition, and the tax line with that hotel's own confirmed percentage ("- Tax: +26%" is Elegant's, Silver Sand has 16%). Deal conditions are read in the words used now
  ("booked 7 or more days before check-in", "3 or more nights", "check-in today or tomorrow", "check-in day Thu/Fri/Sat", "booked 15:00 to 23:59 Pakistan time", "Ends 31 Dec 2026").
  A deal in other words is not offered, and that is logged.
- No guessing: a row or tax line with TO CONFIRM is not used. When a doc is missing, or it says "the bot do not quote prices" (Shiza Inn now), the bot gives no price:
  questions about rates and bookings go to staff, room photos are shown without a price.
- One deal per booking, the biggest discount, only when it beats the offer. "FULL advance payment" in `deals` marks it as paid in advance (Elegant).
- **Free rooms are not checked.** The inventory will be in the KB later (Shoaib, 23 Dec). Until then the guest reads that our team confirms the room, and the staff alert says to check it.
  When it is built, website bookings must lower the same count, or a room can be sold twice.
- While a website still shows older rates than the KB (Elegant, until the client answers the rates form), the bot and the website give different prices.

**Test with chosen numbers first (Shoaib, 22 Dec: Elegant is a test until the KB is complete).** "Who the bot answers" starts at *Test*: only the phone numbers written there
are answered (`testNumbers`, 20 at most). Every other guest gets nothing from the bot: no reply, label or alert. A test works only in Staff mode, so it can't block a room or
send Meta a Purchase, and it also reads `guest-faq-bot` answers that are still DRAFT. *All guests* is the launch: it needs APPROVED answers and Shoaib's yes.
The reception phone itself can't be a test number when it is the hotel's WhatsApp number. Still switch off the ABS "Instant reply" only at launch, not for the test.

A typed question is matched to an answer by the words of its title, or a facility its answer names (`topicAsked` in `common.ts`).

No new SQL: everything is stored in the existing `booking_bot` and `wa_bot_sessions.data`. Still needed before switch-on: the checklist above (steps 1 to 4),
then step 5 with "Staff" and the alert email, then the test with your own number.

Not built yet: the staff "make booking" button in the chat (dashboard entry, WhatsApp and email confirmation, Meta Purchase), answers in Roman Urdu, reading voice notes,
and the Silver Sand WhatsApp number (not connected yet).

### The easy flow (22 Dec 2026, Shoaib approved the plan with form and photos)
Staff mode only (`request.ts`). Every answer is ONE message; a hint is part of that message, never a second one.
Only the location answer has two: the hotel's pin on the map first (a Google Maps link when WhatsApp refuses the pin), then the address with the buttons.
The pin, name and address come from the KB doc `nap` ("Map pin" or "Coordinates").

```
Hi -> hotel photo: Book a room | Rooms & photos | Hotel info (every topic with a number; the most asked are buttons)
Book a room -> booking form (dates, guests, name, email) -> free rooms with total -> check -> Send request -> staff
Any time: hotel info -> Continue booking | More info | Main menu
          photo cards -> Book this room | More photos, when every room has two or more; those photos have no text, only the button WhatsApp insists on (write "continue" to go back to the booking)
```
- **No popups** (Shoaib, 22 Dec): no WhatsApp lists, they open as a sheet over the chat. Three reply buttons at most; the rest is a number (hotel info, rooms without photos) or a word
  ("staff", "menu", "change", "new booking", "continue"). Free rooms are photo cards with the price. Only the booking form opens on its own.
- **All details at once:** in the form, or typed in one message ("25 Dec, 2 nights, 2 adults, Ali Khan", `details.ts`). Only what is missing is asked.
- **Old buttons keep working** at any step. A question in the middle of a booking doesn't lose the booking.
- **A date that has just passed** is asked about ("Did you mean 6 Dec 2027?"); dates in confirmations and summaries show the year.
- **After the hand-over** the bot still answers hotel questions and photos until a person writes. What the guest types otherwise is left for staff, and the alert keeps repeating.
  A guest who fills in a booking form then, or taps "New booking", starts a new request that goes to staff with its own alert.
- The name saved in the hotel's phone book is never shown to the guest.
- **For a person, not the bot** (`intents.ts`): two or more rooms or a big group, a better price, a complaint, a bill, a stay of a few hours, events and long stays, the rules for
  couples, cancelling or changing a booking, and questions without an approved answer (card, lift, driver). Staff get the reason and the guest's words. If the guest then writes a date, the booking goes on.
  A question for staff in the same message as a date is added to the alert of the booking request.
- **Roman Urdu is understood, the answers are English**: dates ("kal", "jumma"), counts ("do raat teen log"), names ("mera naam ... hai"), "theek hai bhej do". Voice messages and photos are not read; the bot says so.
- **Booking form** (`form.ts`): a WhatsApp Flow without a server, found by its name `hotel_booking_form_v2` in each number's account. As a draft it is used only in test mode;
  for launch it must be published. Create it with `npx tsx scripts/booking-form.ts` and `POST /v1/flows`. Elegant has it as a draft; Silver Sand and Shiza Inn don't yet.
  Without a form the bot asks for the same details in one message. Guests on WhatsApp Web may not be able to open it, so the message always says they can type.
- **Photos** come from the KB doc `guest-faq-bot`, table "Room photos" (Room, Photo; https .jpg/.png; the row "Hotel" is the greeting photo), under the same approval as the answers.

### Speed (22 Dec 2026)
In Shoaib's first test of the easy flow an answer took 8 to 16 seconds, and 22 when it needed prices from the hotel's website (they now come from the KB). What is read from the database is now asked at the same time, not one after
the other, and what changes rarely is remembered (`cache.ts`):
- The KB answers, rooms, rates, photos and pin, and the hotel's connection: at most 5 minutes old. The settings on the Booking bot card (on/off, test numbers) are read every time.
- `wa_get_messages` shows `botMs` on each answer of the bot: `arrived` (guest's phone to us, through Meta and Socially Snap), `read`, `decided`. Sending comes on top.

### Silver Sand and Shiza Inn
Their sites have a read-only `POST /api/bot/booking` (`quote` and `lookup`, no `create`), so only Staff mode can be switched on for them (`hotelCanRunBot`).
A group that no single room fits goes to staff, because they may need two rooms. Before switch-on, for each hotel: its site branch deployed, its number connected
and linked to its project in ABS, its booking source connected (`project_booking_sources.site_url` is set by SQL, there is no field for it), its own `guest-faq-bot` approved, and its own alert email.

Setting `site_url` (ABS Supabase, SQL editor), after the booking source is connected on the Bookings page. Look up the project's id first, and never
use one hotel's website for another:

```sql
select s.project_id, p.name, s.kind, s.site_url from project_booking_sources s join client_projects p on p.id = s.project_id;
-- Silver Sand: https://www.hotelsilversandmultan.com   Shiza Inn: https://hotelshizainn.com
update project_booking_sources set site_url = 'https://hotelshizainn.com' where project_id = '<the project id from above>';
```
