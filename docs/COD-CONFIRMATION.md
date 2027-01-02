# Cash-on-delivery confirmation on WhatsApp

A new COD order in Shopify gets a WhatsApp message with Confirm and Cancel buttons, from the store's own number that is linked in ABS. Off until the API Vault has a complete `cod_confirm` entry.

## What happens
1. Shopify calls `POST /api/shopify/cod-orders` (signed). The order is saved in `wa_cod_orders`, then the template `ah_cod_order_confirm` goes out. An order gets it once, also when Shopify calls twice.
2. **Confirm:** a thank-you message and the order tag `confirmed`. **Cancel:** a reply, the tag `cancel requested` and an email. The order itself is never cancelled. The last press counts.
3. **No answer after 4 hours:** one reminder (`ah_cod_order_reminder`), from 9 am to 9 pm UAE time, unless the customer has written meanwhile.
4. **No answer after 24 hours:** the tag `no answer` and an email to call the customer. The same with `whatsapp failed` when the message could not be sent or delivered.
5. An order that was cancelled in Shopify gets no reminder. With the Shopify app, neither does a fulfilled one.

## Offers
For orders with one Q116 set, and off until the API Vault has a `cod_offers` entry with `numbers` (a list, or `all`).

1. About an hour after **Confirm**: a 20W power bank for AED 79.99. Not sent when the customer has written meanwhile, or when the order already has one.
2. Six days after Confirm: the template `ah_cod_parcel_received` asks if the parcel arrived. "Not yet" and "Problem" send an email. It is not asked when the order has two or more sets.
3. After **Received**: a thank-you with the link to the reviews of the Q116 page (Judge.me), and a second set for AED 109.99 at the next run. The second set is not offered when the customer has written in the chat meanwhile.

Until the end of 10 January 2027 (UAE) offers 1 and 3 open with a New Year greeting, call the price a New Year discount and carry a 2027 picture with the price on it. The order confirmation, the reminder and the parcel question stay neutral: they are utility templates, where Meta allows no promotion.

- Sent from 9 am to 6 pm UAE time, each at most once. With a list of numbers there are no waiting times and no hours, for testing.
- A yes sends an email. Staff change or create the order in Shopify; nothing changes there by itself.
- **Stop offers** ends offers and the parcel question for that customer (`wa_contacts.offers_stopped_at`). Order messages go on.
- An order cancelled in Shopify gets no reminder and no offer. This comes from the "Order cancellation" webhook; an order only fulfilled there is seen by the Shopify app alone.
- Products, prices and texts are in `offers.ts`. Change a price there when it changes in the store.
- Setup: the `wa_cod_offers` block in `supabase/dashboard-schema.sql`, before the code goes live.

## Setup
1. Run the `wa_cod_orders` block at the end of `supabase/dashboard-schema.sql`, with the `cod-confirm` cron line. It is a job of its own because `whatsapp-auto` can be paused from the dashboard.
2. **Shopify webhook:** Settings > Notifications > Webhooks > Create webhook. Event "Order creation", JSON, URL `https://adsbyshoaib.com/api/shopify/cod-orders`. Then a second one with the event "Order cancellation" and the same URL. The signing secret is shown on that page.
3. **Shopify app for the tags** (Dev Dashboard, in the store's own organization): scopes `read_orders` and `write_orders`, installed on the store. Without it only the tags are missing.
4. **API Vault entry `cod_confirm`:**

| Field | Value |
| --- | --- |
| `phone` | The store's WhatsApp number |
| `shop` | `something.myshopify.com` |
| `webhook_secret` | From step 2 |
| `alert_email` | Where the emails go |
| `test_numbers` | Only these numbers get messages, separated by commas. `all` = every customer |
| `app_client_id`, `app_client_secret` | From step 3, or both empty |

To stop it, switch the entry off (it counts within a minute).

## Good to know
- Both templates are on the store's own WhatsApp account and need Meta's approval. Their text is copied in `lib/whatsapp/cod-confirm/rules.ts` for the inbox; change both together.
- The WhatsApp account needs a payment method at Meta, or templates are accepted and then fail (131042).
- On Shopify Basic a custom app can't read customer names, phones or addresses. That is why they come from the admin webhook and the app only sets tags. **Not checked yet:** that the admin webhook carries the full address on Basic.
- Another confirmation app on the store must be off, or customers get two messages.

Rules and tests: `lib/whatsapp/cod-confirm/`.
