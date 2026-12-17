import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { verifyAccessToken, MCP_METADATA_URL } from "@/lib/mcp-oauth";
import { registerRemoteSocialTools } from "@/lib/mcp-remote-tools";
import { PLANNER_INSTRUCTIONS } from "@/lib/mcp-planner-tools";
import { registerMarketingTools } from "@/lib/mcp-marketing-tools";
import { registerKnowledgeTools, KB_SERVER_INSTRUCTIONS } from "@/lib/mcp-knowledge-tools";
import { registerSociallySnapPlatformTool, registerWhatsAppTools } from "@/lib/mcp-whatsapp-tools";
import { registerMcpUserAdminTools } from "@/lib/mcp-user-admin-tools";
import { registerCollabAdminTools } from "@/lib/mcp-collab-admin-tools";
import { registerDriveBackupTools } from "@/lib/mcp-drive-backup-tools";

/**
 * Remote MCP endpoint for Claude web/mobile/desktop custom connectors —
 * the counterpart to mcp/index.ts (stdio, Claude Code only). Runs stateless
 * (no sessionIdGenerator): Vercel functions don't persist memory between
 * invocations anyway, so a fresh McpServer + transport per request is both
 * the simplest option and the only one that actually works here.
 */

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer resource_metadata="${MCP_METADATA_URL}"`,
    },
  });
}

async function handle(request: Request): Promise<Response> {
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const verified = token ? verifyAccessToken(token) : null;
  // Only admin tokens: a restricted user token (aud "user") must never open the admin tools.
  if (!verified || verified.aud !== "admin") return unauthorized();

  const server = new McpServer({ name: "adsbyshoaib-social-mcp-remote", version: "1.0.0" }, { instructions: `${KB_SERVER_INSTRUCTIONS}
${PLANNER_INSTRUCTIONS}` });
  registerRemoteSocialTools(server);
  registerMarketingTools(server);
  registerKnowledgeTools(server);
  registerWhatsAppTools(server);
  registerSociallySnapPlatformTool(server);
  registerMcpUserAdminTools(server);
  registerCollabAdminTools(server);
  registerDriveBackupTools(server);

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  return transport.handleRequest(request);
}

// Pictures and short videos can take over a minute (lib/media-apis/server.ts stops at 90 s).
export const maxDuration = 100;

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
