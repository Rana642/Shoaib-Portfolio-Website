"use client";

import { useEffect, useState } from "react";
import AuthCard from "@/components/portal/AuthCard";
import { buttonStyles } from "@/components/dashboard/ui";
import { errorCode } from "@/lib/portal/error-report";

/** Any portal page that couldn't load. Shows a code and reports it, so the cause can be looked up (scripts/portal-errors.mjs). */
export default function PortalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const [code] = useState(() => errorCode(error.digest));

  useEffect(() => {
    void fetch("/api/portal/error-report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        path: window.location.pathname,
        message: `${error.name}: ${error.message}`.slice(0, 1000),
        stack: error.stack?.slice(0, 5000),
        browser: navigator.userAgent,
        online: navigator.onLine,
        // Chrome marks a page it has translated; that can break it.
        translated: /\btranslated-/.test(document.documentElement.className),
      }),
      keepalive: true,
    }).catch(() => undefined);
  }, [code, error]);

  return (
    <AuthCard title="This page couldn't load" intro="You're still signed in. Wait a few seconds, then try again.">
      <button type="button" onClick={() => retry()} className={`${buttonStyles.primary} w-full`}>
        Try again
      </button>
      <p className="text-tag text-ink-muted mt-4">
        If it keeps happening, send me this code: <span className="font-mono text-ink select-all">{code}</span>
      </p>
    </AuthCard>
  );
}
