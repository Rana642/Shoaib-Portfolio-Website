# Environment variables by host (names only, never values)

Checked 2026-12-02 against the code (every `process.env` / `env.X` read in `app/` and `lib/`).
Values live in `Shared/secrets/` (never in git) and in each host's settings.

## Hostinger: admin.adsbyshoaib.com (dashboard, API, portal, MCP, webhooks)

| Variable | On Hostinger | What breaks without it |
|---|---|---|
| NEXT_PUBLIC_SUPABASE_URL | ✅ | everything |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | ✅ | login |
| SUPABASE_SERVICE_ROLE_KEY | ✅ | everything server-side |
| NEXT_PUBLIC_SITE_URL (`https://adsbyshoaib.com`) | ✅ | OAuth/login links (lib/public-origin.ts) |
| NEXT_PUBLIC_AUTH_COOKIE_DOMAIN (`.adsbyshoaib.com`) | ✅ | OAuth callbacks on the public domain lose the login |
| CRON_SECRET | ✅ | social poster / GBP reply cron |
| SOCIAL_TOKENS_ENCRYPTION_KEY | ✅ | social account tokens (Planner) |
| META_APP_ID, META_APP_SECRET | ✅ | Facebook/Instagram connect, Meta webhooks |
| WHATSAPP_VIA_SOCIALLY_SNAP | ✅ | WhatsApp routing mode |
| RESEND_API_KEY, RESEND_FROM_EMAIL, RESEND_TO_EMAIL | ✅ | emails |
| NEXT_PUBLIC_SANITY_PROJECT_ID, _DATASET, _API_VERSION | ✅ | website content shown in the dashboard |
| S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET, S3_ENDPOINT, S3_REGION | ✅ | R2 uploads (planner media, intakes) |
| OFFLINE_CONVERSIONS_SECRET | ✅ | offline conversions API |
| **MCP_OAUTH_SIGNING_KEY** | ❌ missing | **ABS MCP connector** (no token can be issued) |
| **API_VAULT_ENCRYPTION_KEY** | ❌ missing | **Contacts, Inquiries**, Drive, Google APIs, GBP client, anything in the API Vault |
| SOCIALLYSNAP_API_KEY_LIVE, SOCIALLYSNAP_WEBHOOK_SECRET | ❌ missing | WhatsApp through Socially Snap (sending, events) |
| SOCIALLYSNAP_API_KEY_TEST | ❌ missing | Socially Snap test mode only (optional) |
| KB_CDN_GITHUB_TOKEN, KB_CDN_REPO | ❌ missing | Knowledge Base image CDN uploads |
| META_CONVERSION_API_TOKEN | ❌ missing | Meta Conversions API events (check if still used) |
| TIKTOK_SANDBOX_MODE | ❌ (leave out) | only for TikTok sandbox testing |

Not needed on Hostinger (website only, now on Cloudflare): NEXT_PUBLIC_GA_ID, NEXT_PUBLIC_GTM_ID, NEXT_PUBLIC_META_PIXEL_ID, NEXT_PUBLIC_CALENDLY_URL.

## Cloudflare Worker `adsbyshoaib-site` (public website, build variables)

NEXT_PUBLIC_SANITY_PROJECT_ID, NEXT_PUBLIC_SANITY_DATASET, NEXT_PUBLIC_SANITY_API_VERSION (set). A Git reconnect wipes them.
Runtime var in `wrangler.jsonc`: ADMIN_ORIGIN = https://admin.adsbyshoaib.com.

## Where values come from

- MCP_OAUTH_SIGNING_KEY: new one generated 2026-12-01, `Shared/secrets/abs-hostinger.env` line 35 (old Vercel value was a Secret and is unreadable).
- API_VAULT_ENCRYPTION_KEY: only in Vercel as a Secret (unreadable). Either a new key + re-entered vault items, or the 30 Dec rotation on Vercel.
- SOCIALLYSNAP_*: Socially Snap dashboard (create a key / webhook secret).
- KB_CDN_GITHUB_TOKEN: new fine-grained GitHub token for the KB CDN repo; KB_CDN_REPO is the repo name.
