import { bridgeConfig, handleEmail, handleGoogle, handleLabel, handleSend } from "@/lib/whatsapp/n8n-bridge";
import { keyMatches } from "@/lib/whatsapp/n8n-bridge/rules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const BASE = "/api/n8n/whatsapp/";
const MAX_BODY = 200_000;
const HANDLERS = { send: handleSend, media: handleSend, label: handleLabel, email: handleEmail };

/** Calls from the n8n bot (docs/N8N-WHATSAPP-BRIDGE.md). */
async function handle(request: Request): Promise<Response> {
  const cfg = await bridgeConfig();
  // The same answer when the bridge is off and when the key is wrong.
  if (!cfg || !keyMatches(request.headers.get("x-bridge-key"), cfg)) return Response.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const path = url.pathname.slice(url.pathname.indexOf(BASE) + BASE.length);
  const body = request.method === "POST" ? await request.text() : undefined;
  if (body && body.length > MAX_BODY) return Response.json({ error: "too large" }, { status: 413 });
  try {
    if (path.startsWith("google/")) return await handleGoogle(cfg, request.method, path.slice("google/".length), url.search, body);
    if (request.method !== "POST" || !Object.hasOwn(HANDLERS, path)) return Response.json({ error: "not found" }, { status: 404 });
    let input: unknown;
    try {
      input = JSON.parse(body ?? "");
    } catch {
      input = null;
    }
    if (!input || typeof input !== "object") return Response.json({ error: "invalid json" }, { status: 400 });
    const answer = await HANDLERS[path as keyof typeof HANDLERS](cfg, input as Record<string, unknown>);
    return Response.json(answer.body, { status: answer.status });
  } catch (error) {
    console.error("[n8n-bridge]", path.split("/")[0], error instanceof Error ? error.message : "unknown");
    return Response.json({ error: "bridge error" }, { status: 502 });
  }
}

export { handle as GET, handle as POST };
