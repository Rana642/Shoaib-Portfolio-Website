"use client";

import { LoaderCircle } from "lucide-react";
import { buttonStyles, Card } from "@/components/dashboard/ui";
import { useLostPageReload } from "@/components/useLostPageReload";

/** Any dashboard page that couldn't load; a lost connection or an outdated tab reloads by itself. */
export default function DashboardError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const reloading = useLostPageReload(error);
  if (reloading) {
    return (
      <p role="status" className="flex items-center gap-2 text-small text-ink-muted">
        <LoaderCircle className="size-4 animate-spin" aria-hidden /> Loading the page again…
      </p>
    );
  }
  return (
    <Card variant="solid" className="p-6 max-w-lg">
      <p className="font-medium">This page couldn&apos;t load</p>
      <p className="text-small text-ink-muted mt-2">{error.digest ? `Error ${error.digest}` : error.message}</p>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => retry()} className={buttonStyles.primary}>
          Try again
        </button>
        <button type="button" onClick={() => window.location.reload()} className={buttonStyles.secondary}>
          Reload the page
        </button>
      </div>
    </Card>
  );
}
