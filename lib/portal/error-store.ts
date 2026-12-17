import "server-only";
import { isStorageConfigured, uploadObject } from "@/lib/storage";
import { errorCode, memoryLimit, pathOnly, reportKey, type PortalErrorReport } from "./error-report";

/** In our own private storage, not the database: "the database didn't answer" is one of the errors to catch. Never throws. */
export async function savePortalError(report: PortalErrorReport): Promise<void> {
  if (!isStorageConfigured) return;
  try {
    await uploadObject(reportKey(report), Buffer.from(JSON.stringify(report, null, 2)), "application/json");
  } catch (error) {
    console.error("[portal-error] couldn't save the report:", error);
  }
}

// One failing page reloaded over and over shouldn't fill the storage.
const serverLimit = memoryLimit(5, 60 * 60 * 1000);

/** An error thrown while the server rendered a portal page or ran its action (instrumentation.ts). */
export async function saveServerError(error: unknown, path: string, details: Record<string, string>): Promise<void> {
  const e = error as { message?: unknown; stack?: unknown; digest?: unknown };
  const code = errorCode(typeof e?.digest === "string" ? e.digest : undefined);
  if (!serverLimit(code)) return;
  await savePortalError({
    code,
    from: "server",
    at: new Date().toISOString(),
    path: pathOnly(path),
    message: String(e?.message ?? error).slice(0, 1000),
    stack: typeof e?.stack === "string" ? e.stack.slice(0, 5000) : null,
    userId: null,
    details,
  });
}
