"use client";

import { useEffect, useState } from "react";
import { isLostPage, nextReloads, SERVER_POLL_MS, SERVER_WAIT_MS } from "@/lib/lost-page";

const KEY = "lost-page-reloads";

/** The server answers again (any page would do; this one is tiny and never cached). */
async function serverAnswers(): Promise<boolean> {
  try {
    const res = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(SERVER_POLL_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * For an error page: true while it waits to load the page again by itself (see lib/lost-page.ts).
 * It reloads only once the server answers, so a short outage doesn't use up the two reloads
 * on pages that can't load yet (a client's planner, 19 Dec: both went while the site was down).
 */
export function useLostPageReload(error: Error & { digest?: string }): boolean {
  const [reloads] = useState<number[] | null>(() => {
    if (typeof window === "undefined" || !isLostPage(error)) return null;
    try {
      return nextReloads(sessionStorage.getItem(KEY), Date.now());
    } catch {
      return null; // without storage a loop couldn't be stopped
    }
  });
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    if (!reloads) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + SERVER_WAIT_MS;
    const check = async () => {
      if (stopped) return;
      if (await serverAnswers()) {
        if (stopped) return;
        try {
          sessionStorage.setItem(KEY, JSON.stringify(reloads));
        } catch {
          return setGaveUp(true);
        }
        window.location.reload();
      } else if (!stopped) {
        if (Date.now() >= deadline) setGaveUp(true);
        else timer = setTimeout(check, SERVER_POLL_MS);
      }
    };
    timer = setTimeout(check, 1200);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [reloads]);

  return reloads !== null && !gaveUp;
}
