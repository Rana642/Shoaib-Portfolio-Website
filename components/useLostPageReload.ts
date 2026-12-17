"use client";

import { useEffect, useState } from "react";
import { isLostPage, nextReloads } from "@/lib/lost-page";

const KEY = "lost-page-reloads";

/** For an error page: true while it's about to load the page again by itself (see lib/lost-page.ts). */
export function useLostPageReload(error: Error & { digest?: string }): boolean {
  const [reloads] = useState<number[] | null>(() => {
    if (typeof window === "undefined" || !isLostPage(error)) return null;
    try {
      return nextReloads(sessionStorage.getItem(KEY), Date.now());
    } catch {
      return null; // without storage a loop couldn't be stopped
    }
  });

  useEffect(() => {
    if (!reloads) return;
    const timer = setTimeout(() => {
      try {
        sessionStorage.setItem(KEY, JSON.stringify(reloads));
      } catch {
        return;
      }
      window.location.reload();
    }, 1200);
    return () => clearTimeout(timer);
  }, [reloads]);

  return reloads !== null;
}
