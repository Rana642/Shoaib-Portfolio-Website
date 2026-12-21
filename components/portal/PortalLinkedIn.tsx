"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle, Trash2 } from "lucide-react";
import { Card, buttonStyles, inputClasses } from "@/components/dashboard/ui";
import { formatDate } from "@/lib/dashboard/format";
import { cn } from "@/lib/utils";
import { portalDisconnectLinkedIn, portalImportLinkedIn, portalLinkedInChoices, portalRemoveLinkedInPage } from "@/lib/portal/linkedin-actions";
import type { PortalLinkedInState, PortalOrgChoice } from "@/lib/portal/linkedin";

type Pick = { checked: boolean; projectId: string };

/** The portal's LinkedIn screen: the login, the Pages on the client's
 *  projects, and "Choose Pages" to add more. */
export default function PortalLinkedIn({
  state,
  defaultProjectId,
  justConnected,
  error: initialError,
}: {
  state: PortalLinkedInState;
  defaultProjectId: string | null;
  justConnected: boolean;
  error: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<string | null>(justConnected ? "LinkedIn connected. Now choose the Pages to add." : null);
  const [orgs, setOrgs] = useState<PortalOrgChoice[] | null>(null);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const openOnArrival = justConnected && state.connected;
  const [loadingOrgs, setLoadingOrgs] = useState(openOnArrival);

  const showOrgs = (res: Awaited<ReturnType<typeof portalLinkedInChoices>>) => {
    setLoadingOrgs(false);
    if ("error" in res) return setError(res.error);
    setOrgs(res.orgs);
    setPicks(Object.fromEntries(res.orgs.map((o) => [o.organization_urn, { checked: false, projectId: defaultProjectId ?? "" }])));
  };

  const loadOrgs = async () => {
    setError(null);
    setLoadingOrgs(true);
    showOrgs(await portalLinkedInChoices());
  };

  // Straight after the consent screen, open the list of Pages (once).
  useEffect(() => {
    if (openOnArrival) void portalLinkedInChoices().then(showOrgs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = (fn: () => Promise<{ ok: true } | { error: string }>, done: string) =>
    startTransition(async () => {
      setError(null);
      setNotice(null);
      const res = await fn();
      if ("error" in res) return setError(res.error);
      // Shown together with the refreshed page, not a few seconds before it.
      startTransition(() => {
        setNotice(done);
        router.refresh();
      });
    });

  const chosen = orgs?.filter((o) => picks[o.organization_urn]?.checked) ?? [];
  const importChosen = () =>
    startTransition(async () => {
      setError(null);
      setNotice(null);
      if (chosen.some((o) => !picks[o.organization_urn].projectId)) return setError("Pick a business for each Page.");
      const res = await portalImportLinkedIn(chosen.map((o) => ({ urn: o.organization_urn, name: o.name, projectId: picks[o.organization_urn].projectId })));
      if ("error" in res) return setError(res.error);
      startTransition(() => {
        setOrgs(null);
        setNotice(res.added ? `${res.added} Page${res.added === 1 ? "" : "s"} added. The planner can post to ${res.added === 1 ? "it" : "them"} now.` : "Those Pages were already added.");
        router.refresh();
      });
    });

  const disconnect = () => {
    if (!window.confirm("Remove your LinkedIn login? Its access is revoked at LinkedIn, and your Pages stop posting until you connect LinkedIn again.")) return;
    setOrgs(null);
    run(portalDisconnectLinkedIn, "LinkedIn login removed. Its access was revoked at LinkedIn.");
  };

  return (
    <div className="mt-8 space-y-6 max-w-3xl">
      {error && <p className="text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">{error}</p>}
      {notice && <p className="text-small text-ink bg-forest/10 border border-forest/30 rounded-lg px-4 py-3">{notice}</p>}

      <Card variant="solid" className="p-5 md:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid place-items-center size-9 rounded-lg bg-[#0A66C2] text-white font-bold" aria-hidden>
            in
          </span>
          <div className="flex-1 min-w-48">
            <p className="font-medium">LinkedIn login</p>
            <p className="text-small text-ink-muted">
              {state.connected
                ? `Connected ${state.connectedAt ? formatDate(state.connectedAt) : ""}${state.expiresAt ? ` · valid until ${formatDate(state.expiresAt)}` : ""}`
                : "Not connected yet."}
            </p>
          </div>
          {state.connected ? (
            <>
              <button type="button" onClick={loadOrgs} disabled={loadingOrgs || pending} className={buttonStyles.primary}>
                {loadingOrgs && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                Choose Pages
              </button>
              <button type="button" onClick={disconnect} disabled={pending} className={buttonStyles.danger}>
                Remove
              </button>
            </>
          ) : (
            <a href="/api/portal/linkedin/authorize" className={buttonStyles.primary}>
              Connect with LinkedIn
            </a>
          )}
        </div>
      </Card>

      {orgs && (
        <Card variant="solid" className="p-5 md:p-6">
          <p className="font-medium">Your Company Pages</p>
          <p className="text-small text-ink-muted mt-1">The Pages your LinkedIn profile is an admin of. Tick the ones to add and pick the business for each.</p>
          {orgs.length === 0 ? (
            <p className="text-small text-ink-muted mt-4">This LinkedIn profile isn&apos;t an admin of any Company Page.</p>
          ) : (
            <ul className="mt-4 divide-y divide-ink/5 border-y border-ink/5">
              {orgs.map((o) => {
                const pick = picks[o.organization_urn];
                const already = o.onProjects.includes(pick?.projectId ?? "");
                return (
                  <li key={o.organization_urn} className="flex flex-wrap items-center gap-3 py-3">
                    <label className="flex items-center gap-3 flex-1 min-w-48 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pick?.checked ?? false}
                        disabled={already}
                        onChange={(e) => setPicks((p) => ({ ...p, [o.organization_urn]: { ...p[o.organization_urn], checked: e.target.checked } }))}
                        className="size-4 accent-ink"
                      />
                      <span className="font-medium">{o.name}</span>
                      {already && (
                        <span className="inline-flex items-center gap-1 text-tag text-ink-subtle">
                          <Check className="size-3.5" aria-hidden /> Added
                        </span>
                      )}
                    </label>
                    {state.projects.length > 1 && (
                      <select
                        aria-label={`Business for ${o.name}`}
                        value={pick?.projectId ?? ""}
                        onChange={(e) => setPicks((p) => ({ ...p, [o.organization_urn]: { ...p[o.organization_urn], projectId: e.target.value } }))}
                        className={cn(inputClasses, "w-auto")}
                      >
                        {state.projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex items-center justify-end gap-3 mt-4">
            <button type="button" onClick={() => setOrgs(null)} className={buttonStyles.secondary}>
              Cancel
            </button>
            <button type="button" onClick={importChosen} disabled={pending || chosen.length === 0} className={buttonStyles.primary}>
              {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
              Add {chosen.length || ""} Page{chosen.length === 1 ? "" : "s"}
            </button>
          </div>
        </Card>
      )}

      <Card variant="solid" className="p-5 md:p-6">
        <p className="font-medium">Pages the planner posts to</p>
        {state.pages.length === 0 ? (
          <p className="text-small text-ink-muted mt-2">None yet. Connect LinkedIn, then choose your Pages.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink/5 border-t border-ink/5">
            {state.pages.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-3">
                <span className="flex-1">
                  <span className="block font-medium">{p.label}</span>
                  {state.projects.length > 1 && <span className="block text-small text-ink-muted">{p.projectName}</span>}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${p.label}`}
                  disabled={pending}
                  onClick={() => {
                    if (window.confirm(`Remove ${p.label}? The planner stops posting to it. Posts already on LinkedIn stay there.`))
                      run(() => portalRemoveLinkedInPage(p.id), `${p.label} removed.`);
                  }}
                  className={cn(buttonStyles.secondary, "px-2.5")}
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
