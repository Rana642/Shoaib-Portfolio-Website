import type { Instrumentation } from "next";

/** Keeps the real error behind the portal's "This page couldn't load" page; the browser only ever gets its code. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  // As a positive check, so the bundler leaves the storage code out of any edge build.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (!/^\/portal([/?]|$)/.test(request.path)) return;
    const { saveServerError } = await import("./lib/portal/error-store");
    await saveServerError(error, request.path, { method: request.method, route: context.routePath, kind: context.routeType });
  }
};
