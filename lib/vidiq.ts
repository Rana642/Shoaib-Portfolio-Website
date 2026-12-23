import "server-only";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getVaultCredential } from "./marketing-vault";

/**
 * vidIQ has no plain REST API: its API key opens its own MCP server, so the
 * admin MCP talks to that server as an MCP client and passes calls through.
 * The key is read-only on vidIQ's side (no publishing, no comment replies).
 */

const VIDIQ_MCP = "https://mcp.vidiq.com/mcp";
// Cloudflare drops our own request after 100 seconds.
const TIMEOUT_MS = 85_000;

async function withVidiq<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const key = (await getVaultCredential("vidiq")).api_key?.trim();
  if (!key) throw new Error("The 'vidiq' entry in the API Vault has no api_key.");
  const transport = new StreamableHTTPClientTransport(new URL(VIDIQ_MCP), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  });
  const client = new Client({ name: "ads-by-shoaib-admin", version: "1.0.0" });
  try {
    await client.connect(transport);
    return await run(client);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/401|403|unauthori[sz]ed|forbidden/i.test(msg)) {
      throw new Error(`vidIQ refused the key (${msg.slice(0, 200)}). Check the key in the API Vault, or make a new one at app.vidiq.com → Account Settings → MCP.`);
    }
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
}

export type VidiqTool = { name: string; description?: string; inputSchema?: unknown };

export async function vidiqListTools(): Promise<VidiqTool[]> {
  return withVidiq(async (client) => {
    const out: VidiqTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {}, { timeout: TIMEOUT_MS });
      for (const t of page.tools) out.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  });
}

export async function vidiqCallTool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; content: unknown }> {
  return withVidiq(async (client) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: TIMEOUT_MS });
    return { isError: Boolean(res.isError), content: res.structuredContent ?? res.content };
  });
}
