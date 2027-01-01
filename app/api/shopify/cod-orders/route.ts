import { after } from "next/server";
import { codConfig, runCancelledOrder, runNewOrder } from "@/lib/whatsapp/cod-confirm";
import { codOrder, fromShopify, orderId } from "@/lib/whatsapp/cod-confirm/rules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BODY = 1_000_000;

/** Shopify's "Order creation" and "Order cancellation" webhooks (docs/COD-CONFIRMATION.md). Answers at once; the message goes out afterwards. */
export async function POST(request: Request) {
  const cfg = await codConfig();
  const raw = await request.text();
  // The same answer when it is off and when the signature is wrong.
  if (!cfg || raw.length > MAX_BODY || !fromShopify(raw, request.headers.get("x-shopify-hmac-sha256"), cfg.webhookSecret)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  let order = null;
  let cancelled = null;
  try {
    const topic = request.headers.get("x-shopify-topic");
    if (topic === "orders/create") order = codOrder(JSON.parse(raw));
    if (topic === "orders/cancelled") cancelled = orderId(JSON.parse(raw));
  } catch {
    return Response.json({ error: "invalid json" }, { status: 400 });
  }
  if (order) after(() => runNewOrder(cfg, order));
  if (cancelled) after(() => runCancelledOrder(cancelled));
  return Response.json({ ok: true });
}
