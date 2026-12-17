"use client";

import { useState, useTransition } from "react";
import { LoaderCircle, MapPin } from "lucide-react";
import { Card, buttonStyles, inputClasses } from "@/components/dashboard/ui";
import { formatDate } from "@/lib/dashboard/format";
import { portalDisconnectGbp, portalSelectGbpLocation } from "@/lib/portal/google-business-actions";
import type { PortalGbpState } from "@/lib/portal/google-business";
import { orNoAnswer } from "@/lib/portal/no-answer";

/** The portal's Google Business screen: the login, and the one profile this business posts to. */
export default function PortalGoogleBusiness({
  project,
  state,
  justConnected,
  error: initialError,
}: {
  project: { id: string; name: string };
  state: PortalGbpState;
  justConnected: boolean;
  error: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<string | null>(
    justConnected && state.by === "client" ? (state.selected ? "Google connected." : "Google connected. Now choose your Business Profile below.") : null
  );
  const [choice, setChoice] = useState(state.selected?.name ?? "");
  const own = state.by === "client";
  const connectUrl = `/api/portal/google-business/authorize?project=${project.id}`;

  const run = (work: () => Promise<{ ok: true } | { error: string }>, done: string) =>
    startTransition(async () => {
      setError(null);
      setNotice(null);
      const res = await orNoAnswer(work);
      if ("error" in res) return setError(res.error);
      setNotice(done);
    });

  const disconnect = () => {
    if (!window.confirm(`Remove your Google login from ${project.name}? Its posts stop going to Google Business until it's connected again.`)) return;
    run(() => portalDisconnectGbp(project.id), "Google login removed here. To end Socially Snap's access at Google as well, open myaccount.google.com/permissions.");
  };

  return (
    <div className="mt-8 space-y-6 max-w-3xl">
      {error && <p role="alert" className="text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">{error}</p>}
      {notice && <p role="status" className="text-small text-ink bg-forest/10 border border-forest/30 rounded-lg px-4 py-3">{notice}</p>}

      <Card variant="solid" className="p-5 md:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid place-items-center size-9 rounded-lg bg-ink/5 text-ink" aria-hidden>
            <MapPin className="size-5" />
          </span>
          <div className="flex-1 min-w-48">
            <p className="font-medium">{project.name}</p>
            <p className="text-small text-ink-muted">
              {own
                ? `Connected${state.email ? ` as ${state.email}` : ""}${state.connectedAt ? ` on ${formatDate(state.connectedAt)}` : ""}`
                : state.by === "shoaib"
                  ? "I've already connected this one for you, so there's nothing you need to do."
                  : "Not connected yet."}
            </p>
          </div>
          {own ? (
            <button type="button" onClick={disconnect} disabled={pending} className={buttonStyles.danger}>
              Remove
            </button>
          ) : (
            <a href={connectUrl} className={state.by ? buttonStyles.secondary : buttonStyles.primary}>
              {state.by ? "Use my own Google login" : "Connect with Google"}
            </a>
          )}
        </div>
      </Card>

      {own && (
        <Card variant="solid" className="p-5 md:p-6">
          <label htmlFor="gbp-location" className="font-medium">
            Business Profile the planner posts to
          </label>
          <div className="mt-3 flex flex-wrap gap-3">
            <select id="gbp-location" value={choice} onChange={(e) => setChoice(e.target.value)} disabled={pending} className={`${inputClasses} flex-1 min-w-56`}>
              <option value="" disabled>
                Choose a profile
              </option>
              {state.locations.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.address ? `${l.title} (${l.address})` : l.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={pending || !choice || choice === state.selected?.name}
              onClick={() => run(() => portalSelectGbpLocation(project.id, choice), "Saved. The planner posts to this profile now.")}
              className={buttonStyles.primary}
            >
              {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
              Save
            </button>
          </div>
        </Card>
      )}

      {!own && state.selected && (
        <Card variant="solid" className="p-5 md:p-6">
          <p className="font-medium">Business Profile the planner posts to</p>
          <p className="text-small text-ink-muted mt-2">{state.selected.address ? `${state.selected.title}, ${state.selected.address}` : state.selected.title}</p>
        </Card>
      )}
    </div>
  );
}
