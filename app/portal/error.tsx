"use client";

import AuthCard from "@/components/portal/AuthCard";
import { buttonStyles } from "@/components/dashboard/ui";

/** Any portal page that couldn't load, most often because the database didn't answer. */
export default function PortalError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <AuthCard title="This page couldn't load" intro="You're still signed in. Wait a few seconds, then try again.">
      <button type="button" onClick={() => retry()} className={`${buttonStyles.primary} w-full`}>
        Try again
      </button>
    </AuthCard>
  );
}
