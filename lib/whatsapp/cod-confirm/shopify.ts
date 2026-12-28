import "server-only";
import type { CodConfig } from "./rules";

// Order tags through the store's own Shopify app (client credentials, scopes read_orders and write_orders).
const VERSION = "2026-10";
let token: { app: string; value: string; until: number } | null = null;

async function accessToken(cfg: CodConfig, app: NonNullable<CodConfig["app"]>): Promise<string> {
  if (token?.app === app.id && token.until > Date.now()) return token.value;
  const res = await fetch(`https://${cfg.shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: app.id, client_secret: app.secret }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Shopify sign-in answered ${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  token = { app: app.id, value: body.access_token, until: Date.now() + (body.expires_in - 300) * 1000 };
  return token.value;
}

async function graphql(cfg: CodConfig, query: string, variables: object): Promise<Record<string, unknown>> {
  const res = await fetch(`https://${cfg.shop}/admin/api/${VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": await accessToken(cfg, cfg.app!) },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) token = null;
  if (!res.ok) throw new Error(`Shopify answered ${res.status}`);
  const body = (await res.json()) as { data?: Record<string, unknown>; errors?: { message: string }[] };
  if (body.errors?.length || !body.data) throw new Error(body.errors?.[0]?.message ?? "Shopify sent no data");
  return body.data;
}

const gid = (orderId: string) => `gid://shopify/Order/${orderId}`;

/** Null when the tag is on the order, or when no app is set up. Otherwise what went wrong. */
export async function tagOrder(cfg: CodConfig, orderId: string, add: string, remove: string[]): Promise<string | null> {
  if (!cfg.app) return null;
  try {
    const data = await graphql(
      cfg,
      `mutation codTag($id: ID!, $add: [String!]!, $remove: [String!]!) {
        tagsRemove(id: $id, tags: $remove) { userErrors { message } }
        tagsAdd(id: $id, tags: $add) { userErrors { message } }
      }`,
      { id: gid(orderId), add: [add], remove },
    );
    return (data.tagsAdd as { userErrors: { message: string }[] }).userErrors[0]?.message ?? null;
  } catch (error) {
    return error instanceof Error ? error.message : "unknown";
  }
}

export async function orderOpen(cfg: CodConfig, orderId: string): Promise<boolean> {
  if (!cfg.app) return true;
  try {
    const { order } = (await graphql(cfg, `query codOrder($id: ID!) { order(id: $id) { cancelledAt displayFulfillmentStatus } }`, { id: gid(orderId) })) as {
      order: { cancelledAt: string | null; displayFulfillmentStatus: string } | null;
    };
    return !!order && !order.cancelledAt && order.displayFulfillmentStatus !== "FULFILLED";
  } catch {
    return true;
  }
}
