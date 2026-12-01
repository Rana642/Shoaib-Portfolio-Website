// adsbyshoaib.com on Cloudflare.
//
// The public website is static files (./out, built by scripts/build-site.mjs) that
// Cloudflare serves directly. Every path the website does not own (API, dashboard,
// client portal, payments, webhooks, MCP, OAuth) runs the Worker below, which
// forwards it unchanged to the admin host (ADMIN_ORIGIN in wrangler.jsonc). So
// Meta/WhatsApp/Google webhooks, OAuth redirects and the MCP connector keep their
// adsbyshoaib.com URLs, and the website stays up when the admin host is down.

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/favicon.ico") {
      return env.ASSETS.fetch(new Request(new URL("/icon.png", url), request));
    }

    // Pages people open in a browser (dashboard, portal, payments, client links)
    // are sent straight to the admin host, so their traffic never runs through
    // Cloudflare. Only API calls, webhooks and OAuth metadata are forwarded below.
    const isPage = !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/.well-known/");
    if (isPage && (request.method === "GET" || request.method === "HEAD")) {
      return Response.redirect(new URL(url.pathname + url.search, env.ADMIN_ORIGIN).toString(), 302);
    }

    const target = new URL(url.pathname + url.search, env.ADMIN_ORIGIN);
    const headers = new Headers(request.headers);
    headers.set("X-Forwarded-Host", url.host);
    headers.set("X-Forwarded-Proto", "https");

    let upstream;
    try {
      upstream = await fetch(target, {
        method: request.method,
        headers,
        body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
        redirect: "manual",
      });
    } catch {
      return new Response("The admin server is not reachable right now. Please try again in a minute.", {
        status: 502,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    // Keep redirects on adsbyshoaib.com instead of sending people to the admin host.
    const response = new Response(upstream.body, upstream);
    const location = response.headers.get("location");
    if (location) {
      const admin = new URL(env.ADMIN_ORIGIN);
      const loc = new URL(location, target);
      if (loc.host === admin.host) {
        loc.protocol = url.protocol;
        loc.host = url.host;
        response.headers.set("location", loc.toString());
      }
    }
    return response;
  },
};
