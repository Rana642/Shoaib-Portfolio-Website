"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle, Trash2 } from "lucide-react";
import { Card, buttonStyles, inputClasses } from "@/components/dashboard/ui";
import { FacebookIcon, InstagramIcon } from "@/components/ui/SocialIcons";
import { formatDate } from "@/lib/dashboard/format";
import { portalDisconnectFacebook, portalFacebookChoices, portalImportFacebook, portalRemoveFacebookAccount } from "@/lib/portal/facebook-actions";
import type { PortalFacebookState, PortalPageChoice } from "@/lib/portal/facebook";
import { cn } from "@/lib/utils";

const CONNECT = "/api/portal/facebook/authorize";

type Pick = { checked: boolean; projectId: string };

/** The portal's Facebook screen: the login, the accounts on the client's
 *  projects, and "Choose Pages" to add more. */
export default function PortalFacebook({
  state,
  defaultProjectId,
  justConnected,
  error: initialError,
}: {
  state: PortalFacebookState;
  defaultProjectId: string | null;
  justConnected: boolean;
  error: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<string | null>(justConnected ? "Facebook connected. Now choose the Pages to add." : null);
  const [pages, setPages] = useState<PortalPageChoice[] | null>(null);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const openOnArrival = justConnected && Boolean(state.login);
  const [loading, setLoading] = useState(openOnArrival);

  const showPages = (res: Awaited<ReturnType<typeof portalFacebookChoices>>) => {
    setLoading(false);
    if ("error" in res) return setError(res.error);
    setPages(res.pages);
    setPicks(Object.fromEntries(res.pages.map((p) => [p.pageId, { checked: false, projectId: defaultProjectId ?? "" }])));
  };

  const loadPages = async () => {
    setError(null);
    setLoading(true);
    showPages(await portalFacebookChoices());
  };

  // Straight after the consent screen, open the list of Pages (once).
  useEffect(() => {
    if (openOnArrival) void portalFacebookChoices().then(showPages);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setPick = (id: string, change: Partial<Pick>) => setPicks((all) => ({ ...all, [id]: { ...all[id], ...change } }));
  const isAdded = (p: PortalPageChoice) => p.onProjects.includes(picks[p.pageId]?.projectId ?? "");

  const run = (work: () => Promise<{ ok: true; added?: number } | { error: string }>, done: (added: number) => string) =>
    startTransition(async () => {
      setError(null);
      setNotice(null);
      const res = await work();
      if ("error" in res) return setError(res.error);
      // Shown together with the refreshed page, not a few seconds before it.
      startTransition(() => {
        setPages(null);
        setNotice(done(res.added ?? 0));
        router.refresh();
      });
    });

  const chosen = pages?.filter((p) => picks[p.pageId]?.checked && !isAdded(p)) ?? [];
  const importChosen = () => {
    if (chosen.some((p) => !picks[p.pageId].projectId)) return setError("Pick a business for each Page.");
    run(
      () => portalImportFacebook(chosen.map((p) => ({ pageId: p.pageId, projectId: picks[p.pageId].projectId }))),
      (n) => (n ? `${n} account${n === 1 ? "" : "s"} added. The planner can post to ${n === 1 ? "it" : "them"} now.` : "Those Pages were already added.")
    );
  };

  const disconnect = () => {
    if (window.confirm("Remove your Facebook login? The Pages and Instagram accounts added with it are taken off the planner. Posts already published stay up."))
      run(portalDisconnectFacebook, () => "Facebook login removed.");
  };

  return (
    <div className="mt-8 space-y-6 max-w-3xl">
      {error && (
        <p role="alert" className="text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-small text-ink bg-forest/10 border border-forest/30 rounded-lg px-4 py-3">
          {notice}
        </p>
      )}

      <Card variant="solid" className="p-5 md:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[#0866FF]" aria-hidden>
            <FacebookIcon className="size-8" />
          </span>
          <div className="flex-1 min-w-48">
            <p className="font-medium">{state.login ? state.login.name : "Facebook login"}</p>
            <p className="text-small text-ink-muted">
              {state.login
                ? `Connected ${formatDate(state.login.connectedAt)}${state.login.expiresAt ? `, valid until ${formatDate(state.login.expiresAt)}` : ""}`
                : "Not connected yet."}
            </p>
          </div>
          {state.login ? (
            <>
              <button type="button" onClick={loadPages} disabled={loading || pending} className={cn(buttonStyles.primary, "min-h-11")}>
                {loading && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                Choose Pages
              </button>
              <a href={CONNECT} className={cn(buttonStyles.secondary, "min-h-11")}>
                Connect again
              </a>
              <button type="button" onClick={disconnect} disabled={pending} className={cn(buttonStyles.danger, "min-h-11")}>
                Remove
              </button>
            </>
          ) : (
            <a href={CONNECT} className={cn(buttonStyles.primary, "min-h-11")}>
              Connect with Facebook
            </a>
          )}
        </div>
      </Card>

      {pages && (
        <Card variant="solid" className="p-5 md:p-6">
          <h2 className="font-medium">Your Pages</h2>
          <p className="text-small text-ink-muted mt-1">
            Tick the Pages to add. If one is missing, choose Connect again and allow that Page on Facebook&apos;s screen.
          </p>
          {pages.length === 0 ? (
            <p className="text-small text-ink-muted mt-4">Facebook didn&apos;t share any Page with this login.</p>
          ) : (
            <ul className="mt-4 divide-y divide-ink/5 border-y border-ink/5">
              {pages.map((p) => {
                const added = isAdded(p);
                return (
                  <li key={p.pageId} className="flex flex-wrap items-center gap-3 py-3">
                    <label className="flex items-center gap-3 flex-1 min-w-48 min-h-11 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!added && (picks[p.pageId]?.checked ?? false)}
                        disabled={added}
                        onChange={(e) => setPick(p.pageId, { checked: e.target.checked })}
                        className="size-4 shrink-0 accent-ink"
                      />
                      <span>
                        <span className="block font-medium">{p.name}</span>
                        <span className="block text-small text-ink-muted">{p.hasInstagram ? "Facebook Page and Instagram" : "Facebook Page only"}</span>
                      </span>
                      {added && (
                        <span className="inline-flex items-center gap-1 text-tag text-ink-muted">
                          <Check className="size-3.5" aria-hidden /> Added
                        </span>
                      )}
                    </label>
                    {state.projects.length > 1 && (
                      <select
                        aria-label={`Business for ${p.name}`}
                        value={picks[p.pageId]?.projectId ?? ""}
                        onChange={(e) => setPick(p.pageId, { projectId: e.target.value })}
                        className={cn(inputClasses, "w-auto min-h-11")}
                      >
                        {state.projects.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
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
            <button type="button" onClick={() => setPages(null)} className={cn(buttonStyles.secondary, "min-h-11")}>
              Cancel
            </button>
            <button type="button" onClick={importChosen} disabled={pending || chosen.length === 0} className={cn(buttonStyles.primary, "min-h-11")}>
              {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
              Add {chosen.length || ""} Page{chosen.length === 1 ? "" : "s"}
            </button>
          </div>
        </Card>
      )}

      <Card variant="solid" className="p-5 md:p-6">
        <h2 className="font-medium">Accounts the planner posts to</h2>
        {state.accounts.length === 0 ? (
          <p className="text-small text-ink-muted mt-2">None yet. Connect Facebook, then choose your Pages.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink/5 border-t border-ink/5">
            {state.accounts.map((a) => {
              const Icon = a.platform === "facebook" ? FacebookIcon : InstagramIcon;
              return (
                <li key={a.id} className="flex items-center gap-3 py-3">
                  <span className="shrink-0 text-ink-muted" aria-hidden>
                    <Icon className="size-5" />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block font-medium break-words">{a.label}</span>
                    {state.projects.length > 1 && <span className="block text-small text-ink-muted">{a.projectName}</span>}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${a.label}`}
                    disabled={pending}
                    onClick={() => {
                      if (window.confirm(`Remove ${a.label}? The planner stops posting to it. Posts already published stay up.`))
                        run(() => portalRemoveFacebookAccount(a.id), () => `${a.label} removed.`);
                    }}
                    className={cn(buttonStyles.secondary, "size-11 px-0 justify-center")}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}
