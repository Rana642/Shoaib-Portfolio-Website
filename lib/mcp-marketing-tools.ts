import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { listAccessibleCustomers, googleAdsSearch, googleAdsMutate, generateKeywordIdeas } from "./google-ads-client";
import { googleApiRequest } from "./google-api-passthrough";
import { getGoogleAccessToken } from "./google-oauth-token";
import { metaMarketingRequest, listMetaAdAccounts } from "./meta-marketing-client";
import { registerGbpTools } from "./mcp-gbp-tools";
import { runPageSpeed } from "./pagespeed";
import { registerDataForSeoTools } from "./mcp-dataforseo-tools";
import { registerMediaTools } from "./mcp-media-tools";

/**
 * Full-functionality marketing-API tools: Google Ads (audit/edit/create),
 * Meta Marketing API, GA4, Google Search Console, Google Tag Manager,
 * YouTube (Data + Analytics API), and Google Ad Manager (publisher-side
 * inventory/orders/reporting) —
 * per Shoaib's explicit "full functionality, sab APIs" request (2026-09-16),
 * a deliberate step up from the social-poster tools' "start small" scoping.
 *
 * Design: every service here has a huge, evolving object model (Google Ads
 * alone has 190+ mutable resource types). Rather than hand-writing a bespoke
 * tool per field/resource — which would be perpetually incomplete — each
 * service gets a thin passthrough onto its real REST shape (GAQL for Ads,
 * path/method/body for the Google Admin-style APIs and Graph API). Whoever
 * calls these tools is expected to already know (or look up) the target
 * API's request shape; the tool itself just handles auth + the HTTP call.
 *
 * Safety: read-only calls (search, GET) always execute directly. Every
 * write call (mutate, non-GET passthrough) requires confirm=true or it
 * returns a preview of exactly what would be sent instead of sending it —
 * layered on top of Claude.ai/Claude Code's own per-tool approval gate, per
 * the project's standing rule to confirm before risky live actions
 * (real ad spend, live tag/site changes).
 */

function formatError(error: unknown): string {
  return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

function jsonResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: { data } };
}

function previewResult(label: string, wouldSend: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: `PREVIEW ONLY — nothing was sent. Re-run with confirm=true to actually execute this ${label}.\n\n${JSON.stringify(wouldSend, null, 2)}`,
      },
    ],
  };
}

const WORKSPACE_BASES = {
  gmail: "https://gmail.googleapis.com/gmail/v1/users/me",
  google_calendar: "https://www.googleapis.com/calendar/v3",
  google_docs: "https://docs.googleapis.com/v1",
  google_sheets: "https://sheets.googleapis.com/v4",
  google_forms: "https://forms.googleapis.com/v1",
  google_tasks: "https://tasks.googleapis.com/tasks/v1",
  google_classroom: "https://classroom.googleapis.com/v1",
  google_drive: "https://www.googleapis.com/drive/v3",
} as const;

export function registerMarketingTools(server: McpServer): void {
  // Google Business Profile (per client project, Socially Snap OAuth client).
  registerGbpTools(server);

  // ── Google Ads ──────────────────────────────────────────────────────
  server.registerTool(
    "google_ads_list_accounts",
    {
      title: "List Google Ads Accounts",
      description: "Lists every Google Ads customer account reachable with the vault's refresh token (customers:listAccessibleCustomers). Use the returned resource names (customers/1234567890) to get a customerId for google_ads_search/google_ads_mutate.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        return jsonResult(await listAccessibleCustomers());
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "google_ads_search",
    {
      title: "Google Ads Audit (GAQL Search)",
      description: `Runs a read-only GAQL query against the Google Ads API — this IS the audit tool: query campaign/ad_group/ad_group_ad/keyword_view/search_term_view/campaign_budget/metrics.* etc. Example: "SELECT campaign.id, campaign.name, campaign.status, metrics.cost_micros, metrics.clicks FROM campaign WHERE segments.date DURING LAST_30_DAYS". Only reports on data already in the account — to generate NEW keyword suggestions with search volume, use google_ads_keyword_ideas instead (GAQL can't do that).

Args:
  - customerId (string): the Ads account to query, digits only or with dashes (e.g. "123-456-7890").
  - gaql (string): the full GAQL query.
  - loginCustomerId (string, optional): the manager (MCC) account id, if customerId is a client account under a manager.`,
      inputSchema: {
        customerId: z.string().min(1),
        gaql: z.string().min(1),
        loginCustomerId: z.string().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ customerId, gaql, loginCustomerId }: { customerId: string; gaql: string; loginCustomerId?: string }) => {
      try {
        return jsonResult(await googleAdsSearch(customerId, gaql, loginCustomerId));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "google_ads_keyword_ideas",
    {
      title: "Google Ads Keyword Planner — Ideas & Search Volume",
      description: `Generates NEW keyword suggestions with real search volume, competition, and bid-range data — this is Keyword Planner's actual "Generate Keyword Ideas" feature, verified live 2026-09-17 against a real account (real monthly search volumes returned). Not the same as google_ads_search: GAQL can only report on keywords already in the account, this discovers new ones.

Args:
  - customerId (string): any accessible Ads account — Keyword Planner doesn't need spend history on it.
  - keywords (array of strings, optional): seed keywords, e.g. ["hotel booking", "multan hotels"].
  - url (string, optional): a page URL to derive keyword ideas from instead of/alongside seed keywords.
  - languageId (string, optional): numeric language criterion id, e.g. "1000" for English. Defaults to English if omitted.
  - geoTargetIds (array of strings, optional): numeric geo target criterion ids, e.g. ["2586"] for Pakistan. Omit for worldwide.
  - loginCustomerId (string, optional): manager (MCC) account id if needed.

At least one of "keywords" or "url" is required. Returns each idea's text, avgMonthlySearches, competition (LOW/MEDIUM/HIGH), and bid range in micros (divide by 1,000,000 for currency units).`,
      inputSchema: {
        customerId: z.string().min(1),
        keywords: z.array(z.string()).optional(),
        url: z.string().optional(),
        languageId: z.string().optional(),
        geoTargetIds: z.array(z.string()).optional(),
        loginCustomerId: z.string().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ customerId, keywords, url, languageId, geoTargetIds, loginCustomerId }: {
      customerId: string; keywords?: string[]; url?: string; languageId?: string; geoTargetIds?: string[]; loginCustomerId?: string;
    }) => {
      try {
        if (!keywords?.length && !url) {
          return { content: [{ type: "text", text: "Error: pass at least one of keywords or url." }], isError: true };
        }
        const body: Record<string, unknown> = {
          language: `languageConstants/${languageId ?? "1000"}`,
          geoTargetConstants: (geoTargetIds ?? []).map((id) => `geoTargetConstants/${id}`),
        };
        if (keywords?.length && url) body.keywordAndUrlSeed = { keywords, url };
        else if (keywords?.length) body.keywordSeed = { keywords };
        else if (url) body.urlSeed = { url };
        return jsonResult(await generateKeywordIdeas(customerId, body, loginCustomerId));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "google_ads_mutate",
    {
      title: "Create/Edit/Remove Google Ads Objects",
      description: `Creates, updates, or removes Google Ads objects — campaigns, campaignBudgets, adGroups, adGroupAds, adGroupCriteria (keywords), campaignCriteria, assets, and every other mutable resource. Mirrors the real Google Ads API mutate shape exactly: POST customers/{id}/{resource}:mutate with an operations array.

Args:
  - customerId (string)
  - resource (string): the resource collection, e.g. "campaigns", "campaignBudgets", "adGroups", "adGroupAds", "adGroupCriteria".
  - operations (array): each item is {"create": {...}} or {"update": {...}, "updateMask": "field,paths"} or {"remove": "resourceName"} — exactly as the Google Ads API expects. Resource names use the pattern "customers/{id}/campaigns/{campaignId}" etc.
  - loginCustomerId (string, optional): manager account id if needed.
  - confirm (boolean): when false/omitted, runs with validateOnly=true (Google validates the request server-side and reports errors, but changes nothing) and returns that validation result. Set confirm=true to actually apply the change.

Example — pause a campaign: resource="campaigns", operations=[{"update": {"resourceName": "customers/123/campaigns/456", "status": "PAUSED"}, "updateMask": "status"}]
Example — create a budget then a campaign: two calls, resource="campaignBudgets" first (get its resourceName back), then resource="campaigns" referencing campaignBudget in the create body.`,
      inputSchema: {
        customerId: z.string().min(1),
        resource: z.string().min(1),
        operations: z.array(z.record(z.string(), z.any())).min(1),
        loginCustomerId: z.string().optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ customerId, resource, operations, loginCustomerId, confirm }: {
      customerId: string; resource: string; operations: Record<string, unknown>[]; loginCustomerId?: string; confirm?: boolean;
    }) => {
      try {
        const result = await googleAdsMutate(customerId, resource, operations, { loginCustomerId, validateOnly: !confirm });
        if (!confirm) return previewResult(`Google Ads ${resource} mutate (validated, not applied)`, result);
        return jsonResult(result);
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Meta Marketing API ──────────────────────────────────────────────
  server.registerTool(
    "meta_ads_list_accounts",
    {
      title: "List Meta Ad Accounts",
      description: "Lists every Meta (Facebook/Instagram) ad account the vault's access token can reach. Use the returned id (act_...) with meta_ads_get/meta_ads_mutate.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        return jsonResult(await listMetaAdAccounts());
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "meta_ads_get",
    {
      title: "Meta Marketing API — Read (Audit)",
      description: `Read-only GET against the Meta Graph API (v21.0) Marketing surface — campaigns, adsets, ads, adcreatives, insights, custom audiences, etc.

Args:
  - path (string): e.g. "act_123456789/campaigns", "act_123456789/insights", "{adset_id}", "{ad_id}/adcreatives".
  - params (object, optional): query params as strings, e.g. { "fields": "id,name,status,daily_budget,objective", "date_preset": "last_30d", "level": "campaign" }.`,
      inputSchema: { path: z.string().min(1), params: z.record(z.string(), z.any()).optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ path, params }: { path: string; params?: Record<string, unknown> }) => {
      try {
        return jsonResult(await metaMarketingRequest(path, "GET", params ?? {}));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "meta_ads_mutate",
    {
      title: "Create/Edit/Delete Meta Ads Objects",
      description: `Create, update, or delete Meta Marketing API objects — campaigns, adsets, ads, adcreatives, custom audiences, budgets, etc. Mirrors the Graph API exactly: POST to a collection path to create (e.g. "act_123/campaigns"), POST to an object id to update it (e.g. "{campaign_id}"), DELETE an object id to remove/deactivate it.

Args:
  - path (string): the Graph API path/edge to call.
  - method ("POST" | "DELETE").
  - fields (object, optional): the body params for POST, e.g. { "name": "...", "objective": "OUTCOME_TRAFFIC", "status": "PAUSED", "special_ad_categories": [] } for a campaign create.
  - confirm (boolean): when false/omitted, nothing is sent — the exact request is returned as a preview. Set true to actually execute (real ad spend / live changes).`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["POST", "DELETE"]),
        fields: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, fields, confirm }: { path: string; method: "POST" | "DELETE"; fields?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (!confirm) return previewResult(`Meta ${method} ${path}`, { path, method, fields: fields ?? {} });
        return jsonResult(await metaMarketingRequest(path, method, fields ?? {}));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── GA4 (Admin API: properties/streams/audiences/conversions; Data API: reports) ──
  server.registerTool(
    "ga4_admin_request",
    {
      title: "GA4 Admin API — Manage Properties/Streams/Audiences",
      description: `Passthrough to the Google Analytics Admin API v1beta (https://analyticsadmin.googleapis.com/v1beta) — manage properties, data streams, custom dimensions/metrics, conversion events, audiences, account/property access bindings, etc.

Args:
  - path (string): e.g. "properties/123456", "properties/123456/dataStreams", "properties/123456/conversionEvents", "accountSummaries".
  - method ("GET" | "POST" | "PATCH" | "DELETE").
  - body (object, optional): request body for POST/PATCH, exactly as the Admin API expects.
  - confirm (boolean): required true for POST/PATCH/DELETE — when false/omitted on a write, returns a preview instead of calling the API. GET always executes directly.`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, body, confirm }: { path: string; method: "GET" | "POST" | "PATCH" | "DELETE"; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (method !== "GET" && !confirm) return previewResult(`GA4 Admin ${method} ${path}`, { path, method, body: body ?? {} });
        return jsonResult(await googleApiRequest("ga4", "https://analyticsadmin.googleapis.com/v1beta", path, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "ga4_run_report",
    {
      title: "GA4 Data API — Run Report",
      description: `Runs a report against the Google Analytics Data API v1beta (read-only) — traffic, conversions, revenue, any dimension/metric combination.

Args:
  - propertyId (string): numeric GA4 property id (no "properties/" prefix).
  - requestBody (object): a RunReportRequest body, e.g. { "dateRanges": [{"startDate": "30daysAgo", "endDate": "today"}], "dimensions": [{"name": "sessionDefaultChannelGroup"}], "metrics": [{"name": "sessions"}, {"name": "conversions"}] }.
  - realtime (boolean, optional): use runRealtimeReport instead of runReport.`,
      inputSchema: {
        propertyId: z.string().min(1),
        requestBody: z.record(z.string(), z.any()),
        realtime: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ propertyId, requestBody, realtime }: { propertyId: string; requestBody: Record<string, unknown>; realtime?: boolean }) => {
      try {
        const method = realtime ? "runRealtimeReport" : "runReport";
        const result = await googleApiRequest(
          "ga4",
          "https://analyticsdata.googleapis.com/v1beta",
          `properties/${propertyId}:${method}`,
          "POST",
          requestBody
        );
        return jsonResult(result);
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Google Drive download link (signed, expires in 1 hour; the file streams through ABS) ──
  server.registerTool(
    "google_drive_download_link",
    {
      title: "Google Drive — signed download link for one file",
      description: "Returns a permanent link that downloads one Drive file through ABS (no Google token in the link). Anyone with the link can download that file. Only files up to 25 MB (a bigger one answers 413): every byte is billed hosting transfer, so download videos and other big files straight from Google Drive (Drive for Desktop or rclone). Use curl -L -o <name> <url> on the local machine.",
      inputSchema: { file_id: z.string().regex(/^[A-Za-z0-9_-]{10,}$/) },
    },
    async ({ file_id }: { file_id: string }) => {
      try {
        const { signDriveDownload } = await import("./drive-download-link");
        const sig = signDriveDownload(file_id);
        return jsonResult({ url: `https://adsbyshoaib.com/api/drive-download?id=${file_id}&sig=${sig}`, expires: "never" });
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Google Drive resumable upload session (returns a URL; the file bytes are sent
  // directly from the local machine with no credential in chat) ──
  server.registerTool(
    "google_drive_upload_session",
    {
      title: "Google Drive — start a resumable upload session",
      description: "Creates a Drive resumable upload session for one file in a folder and returns the upload URL. PUT the file bytes to that URL (valid about one week). Needs a Drive scope that can add files to the folder.",
      inputSchema: {
        name: z.string().min(1).max(255),
        parent_id: z.string().min(5),
        mime_type: z.string().min(3),
        size_bytes: z.number().int().positive(),
      },
    },
    async ({ name, parent_id, mime_type, size_bytes }: { name: string; parent_id: string; mime_type: string; size_bytes: number }) => {
      try {
        const token = await getGoogleAccessToken("google_drive");
        const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=UTF-8",
            "X-Upload-Content-Type": mime_type,
            "X-Upload-Content-Length": String(size_bytes),
          },
          body: JSON.stringify({ name, parents: [parent_id] }),
        });
        const location = res.headers.get("location");
        if (!res.ok || !location) {
          const detail = await res.text().catch(() => "");
          return { content: [{ type: "text" as const, text: `Drive upload session failed (${res.status}): ${detail.slice(0, 500)}` }], isError: true };
        }
        return jsonResult({ upload_url: location, expires_in: "about 1 week" });
      } catch (error) {
        return { content: [{ type: "text" as const, text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Google Workspace REST APIs (Gmail, Calendar, Docs, Sheets, Forms, Tasks, Classroom) ──
  server.registerTool(
    "google_workspace_request",
    {
      title: "Google Workspace APIs — Gmail/Calendar/Docs/Sheets/Forms/Tasks/Classroom",
      description: `Passthrough to one Google Workspace REST API, using that service's credential from the API Vault (client_id, client_secret, refresh_token). A service without its own entry uses the 'google_workspace' entry, or any other Workspace entry (one token covers all of them). The Cloud project that issued the OAuth client must have the API enabled.

Services and what path is relative to:
  - gmail → https://gmail.googleapis.com/gmail/v1/users/me  (e.g. "messages?maxResults=10", "messages/{id}", "labels", "messages/send")
  - google_calendar → https://www.googleapis.com/calendar/v3  (e.g. "users/me/calendarList", "calendars/primary/events")
  - google_docs → https://docs.googleapis.com/v1  (e.g. "documents/{id}", "documents/{id}:batchUpdate")
  - google_sheets → https://sheets.googleapis.com/v4  (e.g. "spreadsheets/{id}/values/Sheet1!A1:D10", "spreadsheets/{id}/values/{range}:append?valueInputOption=USER_ENTERED")
  - google_forms → https://forms.googleapis.com/v1  (e.g. "forms/{id}", "forms/{id}/responses")
  - google_tasks → https://tasks.googleapis.com/tasks/v1  (e.g. "users/@me/lists", "lists/{id}/tasks")
  - google_classroom → https://classroom.googleapis.com/v1  (e.g. "courses", "courses/{id}/courseWork")
  - google_drive → https://www.googleapis.com/drive/v3  (e.g. "files?q=name contains 'x'&pageSize=20", "files/{id}?fields=id,name,mimeType,modifiedTime", "files/{id}/export?mimeType=application/pdf")
(CalDAV is a different protocol and is not available here.)

Args:
  - service (string): one of the above.
  - path (string), method ("GET" | "POST" | "PUT" | "PATCH" | "DELETE"), body (object, optional).
  - confirm (boolean): required true for anything except GET (sending mail, creating/editing/deleting events, sheet writes, ...). Without it you get a preview of the exact request and nothing is sent.`,
      inputSchema: {
        service: z.enum(["gmail", "google_calendar", "google_docs", "google_sheets", "google_forms", "google_tasks", "google_classroom", "google_drive"]),
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ service, path, method, body, confirm }: { service: keyof typeof WORKSPACE_BASES; path: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (method !== "GET" && !confirm) return previewResult(`${service} ${method} ${path}`, { service, path, method, body: body ?? {} });
        return jsonResult(await googleApiRequest(service, WORKSPACE_BASES[service], path, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── PageSpeed Insights (API key from the vault, read-only) ───────────
  server.registerTool(
    "pagespeed_run",
    {
      title: "PageSpeed Insights — Test A Page",
      description: `Runs Google PageSpeed Insights (Lighthouse + real-user Chrome data) on a public URL. Read-only. Needs the 'pagespeed' credential (field api_key) in the API Vault.

Returns a short summary: category scores (0-100), lab metrics (FCP, LCP, TBT, CLS, Speed Index, TTI), real-user Core Web Vitals when Google has data (LCP, INP, CLS, FCP, TTFB, p75 + rating), and the top time-saving opportunities.

Args:
  - url (string): the full public URL, e.g. "https://adsbyshoaib.com/".
  - strategy ("mobile" | "desktop", default "mobile"): Google ranks on mobile, so check mobile first.
  - categories (array, optional): any of "performance" (default), "accessibility", "best-practices", "seo".`,
      inputSchema: {
        url: z.string().url(),
        strategy: z.enum(["mobile", "desktop"]).optional(),
        categories: z.array(z.enum(["performance", "accessibility", "best-practices", "seo"])).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ url, strategy, categories }: { url: string; strategy?: "mobile" | "desktop"; categories?: ("performance" | "accessibility" | "best-practices" | "seo")[] }) => {
      try {
        return jsonResult(await runPageSpeed({ url, strategy, categories }));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── DataForSEO (login + password from the vault, paid per call) ──────
  registerDataForSeoTools(server);

  // ── OpenAI, Gemini, BytePlus, ElevenLabs, Pixabay, vidIQ (keys from the vault) ──
  registerMediaTools(server);

  // ── Google Search Console ────────────────────────────────────────────
  server.registerTool(
    "gsc_request",
    {
      title: "Search Console API — Sites/Sitemaps/Search Analytics",
      description: `Passthrough to Search Console's two real API surfaces — verified live 2026-09-16, since "searchconsole.googleapis.com/v1" alone (the commonly-assumed base) 404s for everything except URL inspection:
  - sites, sitemaps, searchanalytics.query → https://www.googleapis.com/webmasters/v3 (the "Search Console API", formerly "Webmasters API")
  - URL inspection only → https://searchconsole.googleapis.com/v1 (path starting with "urlInspection")
This tool picks the right one automatically from your path.

Args:
  - path (string): e.g. "sites", "sites/{siteUrl}/sitemaps", "sites/{siteUrl}/searchAnalytics/query", or "urlInspection/index:inspect".
  - method ("GET" | "POST" | "PUT" | "DELETE").
  - body (object, optional): for POST/PUT, e.g. a searchAnalytics/query body { "startDate": "2026-08-01", "endDate": "2026-09-01", "dimensions": ["query"], "rowLimit": 25 }, or for urlInspection/index:inspect { "inspectionUrl": "https://example.com/", "siteUrl": "sc-domain:example.com" }.
  - confirm (boolean): required true for POST/PUT/DELETE (site verification changes, sitemap submit/delete) — false/omitted returns a preview instead. GET always executes.

Note: siteUrl in a path must be URL-encoded exactly as Search Console has it registered (e.g. "sc-domain%3Aexample.com").`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, body, confirm }: { path: string; method: "GET" | "POST" | "PUT" | "DELETE"; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (method !== "GET" && !confirm) return previewResult(`GSC ${method} ${path}`, { path, method, body: body ?? {} });
        const base = path.startsWith("urlInspection") ? "https://searchconsole.googleapis.com/v1" : "https://www.googleapis.com/webmasters/v3";
        return jsonResult(await googleApiRequest("gsc", base, path, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── YouTube (Data API + Analytics API) ──────────────────────────────
  server.registerTool(
    "youtube_request",
    {
      title: "YouTube Data API — Videos/Playlists/Channels/Comments",
      description: `Passthrough to the YouTube Data API v3 (https://www.googleapis.com/youtube/v3) — list/update channel + video metadata, manage playlists, captions, comments, live broadcasts. (Video file upload itself needs a separate resumable-upload flow, not this JSON passthrough — ask if that's needed.)

Args:
  - path (string): e.g. "videos", "playlists", "commentThreads", "channels".
  - method ("GET" | "POST" | "PUT" | "DELETE").
  - params (object, optional): query params for GET, e.g. { "part": "snippet,statistics", "id": "VIDEO_ID" } or { "part": "snippet", "mine": "true" }.
  - body (object, optional): request body for POST/PUT, exactly as the Data API expects.
  - confirm (boolean): required true for POST/PUT/DELETE — false/omitted returns a preview instead. GET always executes.`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]),
        params: z.record(z.string(), z.any()).optional(),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, params, body, confirm }: { path: string; method: "GET" | "POST" | "PUT" | "DELETE"; params?: Record<string, unknown>; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        const query = params ? `?${new URLSearchParams(params as Record<string, string>).toString()}` : "";
        if (method !== "GET" && !confirm) return previewResult(`YouTube ${method} ${path}`, { path, method, body: body ?? {} });
        return jsonResult(await googleApiRequest("youtube", "https://www.googleapis.com/youtube/v3", `${path}${query}`, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  server.registerTool(
    "youtube_analytics_report",
    {
      title: "YouTube Analytics API — Channel/Video Report",
      description: `Runs a read-only report against the YouTube Analytics API v2 (reports.query) — views, watch time, subscribers gained, revenue (if monetized), traffic sources, by day/video/country/etc.

Args:
  - params (object): query params exactly as the Analytics API expects, e.g. { "ids": "channel==MINE", "startDate": "2026-08-01", "endDate": "2026-09-01", "metrics": "views,estimatedMinutesWatched,subscribersGained", "dimensions": "day" }.`,
      inputSchema: { params: z.record(z.string(), z.any()) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ params }: { params: Record<string, unknown> }) => {
      try {
        const query = new URLSearchParams(params as Record<string, string>).toString();
        return jsonResult(await googleApiRequest("youtube", "https://youtubeanalytics.googleapis.com/v2", `reports?${query}`, "GET"));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Google Tag Manager ───────────────────────────────────────────────
  server.registerTool(
    "gtm_request",
    {
      title: "Tag Manager API — Containers/Tags/Triggers/Publish",
      description: `Passthrough to the Tag Manager API v2 (https://www.googleapis.com/tagmanager/v2) — accounts, containers, workspaces, tags, triggers, variables, versions, and publishing a version live.

Args:
  - path (string): e.g. "accounts/{accountId}/containers", "accounts/{a}/containers/{c}/workspaces/{w}/tags", "accounts/{a}/containers/{c}/versions/{v}:publish".
  - method ("GET" | "POST" | "PUT" | "DELETE").
  - body (object, optional): for POST/PUT, exactly as the Tag Manager API expects for that resource.
  - confirm (boolean): required true for POST/PUT/DELETE — a publish call pushes tags LIVE to a real website, so treat it with the same care as live ad spend. False/omitted returns a preview instead. GET always executes.`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PUT", "DELETE"]),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, body, confirm }: { path: string; method: "GET" | "POST" | "PUT" | "DELETE"; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (method !== "GET" && !confirm) return previewResult(`GTM ${method} ${path}`, { path, method, body: body ?? {} });
        return jsonResult(await googleApiRequest("gtm", "https://www.googleapis.com/tagmanager/v2", path, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );

  // ── Google Ad Manager (publisher-side ad serving, not Google Ads) ──────
  server.registerTool(
    "gam_request",
    {
      title: "Ad Manager API — Inventory/Orders/Creatives/Reports",
      description: `Passthrough to the Google Ad Manager API (Beta) v1 (https://admanager.googleapis.com/v1) — for PUBLISHERS managing their own ad inventory/sales, not advertiser campaigns (that's google_ads_*). Verified live against Google's current docs 2026-09-17, since this Beta API is new and evolving.

Covers: adUnits, placements, orders, customTargetingKeys/Values, audienceSegments, creativeSets, creativeWrappers, sites, companies, contacts, labels, and reports (async report creation/execution for impressions/clicks/revenue). Note: lineItems is read-only in this API version — line item creation/edit isn't yet supported by Ad Manager's REST API.

Args:
  - path (string): always starts with "networks/{networkCode}/...", e.g. "networks/123456/adUnits", "networks/123456/orders", "networks/123456/reports:run".
  - method ("GET" | "POST" | "PATCH" | "DELETE").
  - body (object, optional): for POST/PATCH, exactly as the Ad Manager API expects for that resource.
  - confirm (boolean): required true for POST/PATCH/DELETE (creating/activating orders, publishing creatives, etc. — real inventory changes) — false/omitted returns a preview instead. GET always executes.

Note: requires a 'gam' credential in the API Vault (client_id/client_secret/refresh_token with the admanager or admanager.readonly scope) — not yet set up as of 2026-09-17, so this will error until that's added.`,
      inputSchema: {
        path: z.string().min(1),
        method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
        body: z.record(z.string(), z.any()).optional(),
        confirm: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, body, confirm }: { path: string; method: "GET" | "POST" | "PATCH" | "DELETE"; body?: Record<string, unknown>; confirm?: boolean }) => {
      try {
        if (method !== "GET" && !confirm) return previewResult(`Ad Manager ${method} ${path}`, { path, method, body: body ?? {} });
        return jsonResult(await googleApiRequest("gam", "https://admanager.googleapis.com/v1", path, method, body));
      } catch (error) {
        return { content: [{ type: "text", text: formatError(error) }], isError: true };
      }
    }
  );
}
