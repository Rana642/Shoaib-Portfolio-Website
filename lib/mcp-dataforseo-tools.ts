import "server-only";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { answerText, dataForSeoRequest } from "./dataforseo";

/** DataForSEO on the admin MCP: the balance, and a passthrough to any v3 endpoint (lib/dataforseo.ts). */

const fail = (error: unknown) => ({ content: [{ type: "text" as const, text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true });

export function registerDataForSeoTools(server: McpServer): void {
  server.registerTool(
    "dataforseo_balance",
    {
      title: "DataForSEO — Balance",
      description: "The DataForSEO account's money balance (USD) and limits. Free. Needs the 'dataforseo' entry (login, password) in the API Vault.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const answer = await dataForSeoRequest("appendix/user_data", "GET");
        const user = (answer.tasks?.[0]?.result?.[0] ?? {}) as { login?: string; money?: { balance?: number; total?: number }; rates?: unknown };
        if (!user.money) return { content: [{ type: "text" as const, text: answerText(answer) }] };
        return { content: [{ type: "text" as const, text: `Balance: $${(user.money.balance ?? 0).toFixed(2)} (USD) of $${(user.money.total ?? 0).toFixed(2)} paid in so far.` }], structuredContent: { balance_usd: user.money.balance ?? 0 } };
      } catch (error) {
        return fail(error);
      }
    }
  );

  server.registerTool(
    "dataforseo_request",
    {
      title: "DataForSEO — Any v3 Endpoint",
      description: `Calls any DataForSEO v3 endpoint (docs: https://docs.dataforseo.com/v3/). PAID: each call costs money; the answer starts with its cost in USD, so tell the user what it cost. Use the "live" endpoints for an answer right away.

Common paths (POST, body = an array with ONE task object):
  - serp/google/organic/live/advanced  { "keyword": "hotel in multan", "location_name": "Pakistan", "language_code": "en", "device": "mobile", "depth": 20 }
  - keywords_data/google_ads/search_volume/live  { "keywords": ["hotel in multan", "multan hotels"], "location_name": "Pakistan", "language_code": "en" }
  - dataforseo_labs/google/keyword_ideas/live  { "keywords": ["hotel multan"], "location_name": "Pakistan", "language_code": "en", "limit": 50 }
  - dataforseo_labs/google/ranked_keywords/live  { "target": "adsbyshoaib.com", "location_name": "Pakistan", "language_code": "en", "limit": 50 }
  - dataforseo_labs/google/competitors_domain/live  { "target": "elegant-suite.com", "location_name": "Pakistan", "language_code": "en", "limit": 20 }
  - backlinks/summary/live  { "target": "adsbyshoaib.com" }
  - on_page/instant_pages  { "url": "https://adsbyshoaib.com/" }
  - business_data/google/reviews/task_post  (then task_get with the id)
GET paths (free lists): e.g. serp/google/locations, keywords_data/google_ads/languages.

Keep "limit"/"depth" small: bigger answers cost more and are cut at 60,000 characters here.

Args:
  - path (string): the v3 path, without "https://api.dataforseo.com/v3/".
  - method ("POST" | "GET", default POST).
  - body (array of task objects, for POST).`,
      inputSchema: {
        path: z.string().min(3).max(200),
        method: z.enum(["POST", "GET"]).optional(),
        body: z.array(z.record(z.string(), z.any())).max(100).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ path, method, body }: { path: string; method?: "POST" | "GET"; body?: Record<string, unknown>[] }) => {
      try {
        const m = method ?? "POST";
        if (m === "POST" && !body?.length) throw new Error("A POST needs body: an array with at least one task object.");
        return { content: [{ type: "text" as const, text: answerText(await dataForSeoRequest(path, m, body)) }] };
      } catch (error) {
        return fail(error);
      }
    }
  );
}
