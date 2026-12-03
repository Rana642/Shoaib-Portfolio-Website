"use client";

import { useState, useTransition } from "react";
import { LoaderCircle } from "lucide-react";
import { Card, buttonStyles } from "@/components/dashboard/ui";

type Result = { error?: string; ok?: boolean; on?: boolean };

/** On/off for the every-minute WhatsApp cron (auto-replies, follow-ups, broadcasts). */
export function CronSwitch({ initial, onSet }: { initial: boolean | null; onSet: (on: boolean) => Promise<Result> }) {
  const [on, setOn] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const flip = () =>
    start(async () => {
      setErr(null);
      const r = await onSet(!on);
      if (r.error) setErr(r.error);
      else setOn(r.on === true);
    });

  return (
    <Card className="p-5 mb-6 flex flex-wrap items-center gap-4 justify-between">
      <div>
        <p className="font-medium flex items-center gap-2">
          Automation engine
          <span className={`text-tag rounded-full px-2 py-0.5 ${on ? "bg-forest/15 text-ink" : "bg-ink/5 text-ink-subtle"}`}>
            {on === null ? "Not set up" : on ? "On" : "Off"}
          </span>
        </p>
        <p className="text-small text-ink-muted mt-1">
          {on === null
            ? "Run the WhatsApp cron switch SQL in Supabase first."
            : on
              ? "Runs every minute: auto replies, follow-ups and broadcasts. Turn it off after working hours to save server resources."
              : "Paused. Auto replies, follow-ups and broadcasts wait until you turn it on. New messages still come into the inbox."}
        </p>
        {err && <p className="text-small text-red-600 mt-1">{err}</p>}
      </div>
      {on !== null && (
        <button type="button" onClick={flip} disabled={pending} className={on ? buttonStyles.secondary : buttonStyles.primary}>
          {pending && <LoaderCircle className="size-4 animate-spin" />}
          {on ? "Turn off" : "Turn on"}
        </button>
      )}
    </Card>
  );
}
