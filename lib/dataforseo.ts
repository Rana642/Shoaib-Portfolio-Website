import "server-only";
import { getVaultCredential } from "./marketing-vault";

/**
 * DataForSEO v3 (https://docs.dataforseo.com/v3/): Basic auth with the API
 * login and password from the API Vault entry "dataforseo". Every call except
 * the appendix costs money; the answer's `cost` (USD) is passed back so the
 * caller always sees what was spent (Shoaib 2026-11-26: no spend limit, just
 * show the cost).
 */

const BASE = "https://api.dataforseo.com/v3/";
const MAX_TEXT = 60_000;

export type DataForSeoAnswer = {
  status_code?: number;
  status_message?: string;
  cost?: number;
  tasks_count?: number;
  tasks_error?: number;
  tasks?: { id?: string; status_code?: number; status_message?: string; cost?: number; path?: string[]; data?: unknown; result?: unknown[] | null }[];
};

/** A v3 path like "serp/google/organic/live/advanced": relative, no traversal, no query string or host. */
export function cleanPath(raw: string): string {
  const path = raw.trim().replace(/^\/+/, "").replace(/^v3\//, "");
  if (!path || path.length > 200 || !/^[a-z0-9_./-]+$/i.test(path) || path.split("/").some((part) => part === ".." || part === ".")) {
    throw new Error('Give the v3 path only, e.g. "serp/google/organic/live/advanced" or "keywords_data/google_ads/search_volume/live".');
  }
  return path;
}

async function authHeader(): Promise<string> {
  const cred = await getVaultCredential("dataforseo");
  if (!cred.login || !cred.password) throw new Error("The 'dataforseo' entry in the API Vault needs the fields login and password (app.dataforseo.com → API Access).");
  return `Basic ${Buffer.from(`${cred.login}:${cred.password}`).toString("base64")}`;
}

export async function dataForSeoRequest(path: string, method: "GET" | "POST", body?: unknown): Promise<DataForSeoAnswer> {
  const url = new URL(cleanPath(path), BASE);
  const res = await fetch(url, {
    method,
    headers: { Authorization: await authHeader(), "Content-Type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(body ?? []) } : {}),
    signal: AbortSignal.timeout(110_000),
  });
  const text = await res.text();
  let answer: DataForSeoAnswer;
  try {
    answer = JSON.parse(text) as DataForSeoAnswer;
  } catch {
    throw new Error(`DataForSEO answered HTTP ${res.status} without JSON.`);
  }
  if (res.status === 401 || answer.status_code === 40100) throw new Error("DataForSEO refused the login. Check the login and password in the API Vault.");
  if (!res.ok && !answer.status_code) throw new Error(`DataForSEO answered HTTP ${res.status}.`);
  return answer;
}

/** The answer as text for the chat: cost first, then the JSON, cut to a size a chat can hold. */
export function answerText(answer: DataForSeoAnswer): string {
  const taskErrors = (answer.tasks ?? []).filter((t) => t.status_code && t.status_code >= 40000).map((t) => `${t.status_code} ${t.status_message}`);
  const head = [
    `Cost: $${(answer.cost ?? 0).toFixed(4)} (USD)`,
    `Status: ${answer.status_code ?? "?"} ${answer.status_message ?? ""}`.trim(),
    taskErrors.length ? `Task errors: ${taskErrors.join("; ")}` : "",
  ].filter(Boolean);
  const json = JSON.stringify(answer, null, 1);
  const body = json.length > MAX_TEXT ? `${json.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters; ask for fewer results with "limit" or a narrower filter)` : json;
  return `${head.join("\n")}\n\n${body}`;
}
