# n8n WhatsApp bridge

Lets a bot that runs in n8n answer one WhatsApp number that is linked in ABS. ABS keeps the Google and Socially Snap keys;
n8n holds only the bridge key. Off until the API Vault has a complete `n8n_bridge` entry.

## API Vault entry `n8n_bridge`
| Field | Value |
| --- | --- |
| `bridge_key` | A random password of 32 characters or more. The same value goes into n8n (Header Auth, name `X-Bridge-Key`). |
| `n8n_webhook_url` | The workflow's production webhook address (https). |
| `phone` | The WhatsApp number the bot works on. |
| `test_numbers` | Numbers that are answered in a test, separated by commas. `all` = every customer. |
| `alert_email` | Where alerts go. |
| `drive_folder_id` | The Google Drive folder with the bot's files. |

A missing or wrong field keeps the bridge off. Changes count within a minute. To stop the bot, switch the entry off.

## What it does
- **ABS to n8n:** customer messages, `staff_replied` (from the phone app or an inbox; the app's automatic greeting, an emoji and a bot button pressed on the business phone don't count) and `resolved`. Three tries, then an alert email, at most one an hour.
- **n8n to ABS**, all under `/api/n8n/whatsapp/`:
  - `POST send` (`text`, `buttons`, `location`) and `POST media` (a photo or video by its file name). Each needs `contact_id` and `dedupe`; the same `dedupe` is sent once.
  - `POST label`, `POST email` (always to `alert_email`).
  - `GET/POST google/sheets/{id}/values...` and `GET google/drive/{id}/export`, in Google's own shapes.
- **Limits:** only chats of `phone`, and only `test_numbers` while they are set. Google files only from `drive_folder_id` or a folder directly in it. STOP and the 24-hour window are kept by ABS.
- Templates are not supported yet.

Rules and tests: `lib/whatsapp/n8n-bridge/rules.ts`. Don't switch on ABS's own booking bot for the same number: both would answer.
