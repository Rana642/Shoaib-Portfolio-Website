"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, ChevronDown, LayoutGrid, LoaderCircle, Rows3, Settings2 } from "lucide-react";
import {
  connectFacebook,
  connectLinkedIn,
  refreshFacebookPages,
  refreshLinkedInOrgs,
  removeLinkedInLogin,
  removeSecondFacebookLogin,
  saveLinkedInMappings,
  saveMappings,
} from "@/lib/dashboard/actions/social";
import { buttonStyles, Card, inputClasses } from "@/components/dashboard/ui";
import ProjectCombobox from "@/components/dashboard/ProjectCombobox";
import ManualAccountForm from "@/components/dashboard/social/ManualAccountForm";
import { cn } from "@/lib/utils";
import { PLATFORMS, type ConnectionStatus, type PlatformDef, type PlatformKey, type WorkspaceLogin } from "@/lib/social-platforms";
import type { ProjectOption } from "@/lib/dashboard/types";
import type { PageChoice } from "@/lib/social-fb";
import PinterestSettings from "./PinterestSettings";
import type { DiscoveredOrganization } from "@/lib/social-linkedin";
import PlatformTile, { type TikTokVideo, type TileAccount, type TileAction } from "./PlatformTile";
import ConnectionsMatrix from "./ConnectionsMatrix";
import ImportModal, { type ImportChoice, type ImportItem } from "./ImportModal";
import IssuePopover from "./IssuePopover";
import { PlatformChip, StatusPill } from "./platform-ui";

/** Token-free account shape — the page strips encrypted tokens before
 *  anything reaches the browser. */
export type HubAccount = { id: string; project_id: string; platform: string; label: string; external_id: string };

type ImportState =
  | { provider: "facebook"; pages: PageChoice[] }
  | { provider: "linkedin"; orgs: DiscoveredOrganization[] };

/** A login Meta has blocked: posts held since `since` (lib/social-connection-hold.ts). */
export type BlockedInfo = { since: string; posts: number; accounts: string };
/** A Facebook login's health on the Integrations page. `broken`: Meta says the
 *  login itself no longer works (debug_token). `blocked`: posts held behind it —
 *  with a working login those are only waiting for their next try. */
export type LoginHealth = {
  pages: number;
  broken: boolean;
  blocked: BlockedInfo | null;
  /** Permissions the Planner needs that this login hasn't granted (debug_token). */
  missing?: string[];
};
/** A Facebook/Instagram account's stored token: whose login it came from and what's wrong with it. */
export type AccountOwner = { via: string | null; valid: boolean; missing: string[] };
/** Another app's setup, shown as a small link card (Google Business, WhatsApp). */
export type OtherApp = { key: string; title: string; detail: string; href: string };

// Fixed locale + zone so server and browser render the same string (no hydration mismatch).
const pktTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Karachi", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

const byKey = (key: PlatformKey) => PLATFORMS.find((p) => p.key === key) as PlatformDef;

export default function ConnectionsHub({
  projects,
  accounts,
  tiktokStats,
  youtubeSubscribers,
  pinterest = {},
  facebookLogin,
  facebookLogin2,
  facebookHealth,
  facebookHealth2,
  otherBlocked = [],
  otherApps = [],
  accountOwners = {},
  linkedinLogin,
  clientsMissingProject,
  initialProjectId,
  autoImportFacebook,
  autoImportLinkedIn,
  notice,
}: {
  projects: ProjectOption[];
  accounts: HubAccount[];
  tiktokStats: Record<string, { followers: number; likes: number; videos: TikTokVideo[] } | null>;
  youtubeSubscribers: Record<string, number | null>;
  /** By account id: the board and link each Pinterest account posts with. */
  pinterest?: Record<string, { board: string | null; link: string | null }>;
  facebookLogin: WorkspaceLogin;
  /** A second Facebook profile with access to other clients' Pages. */
  facebookLogin2: WorkspaceLogin;
  facebookHealth?: LoginHealth;
  facebookHealth2?: LoginHealth;
  /** Blocked logins that aren't one of the two Facebook logins (Instagram Login accounts…). */
  otherBlocked?: (BlockedInfo & { name: string })[];
  otherApps?: OtherApp[];
  /** By account id: the login each Facebook/Instagram token came from, and its problems. */
  accountOwners?: Record<string, AccountOwner>;
  linkedinLogin: WorkspaceLogin;
  clientsMissingProject: string[];
  initialProjectId: string | null;
  autoImportFacebook: boolean;
  /** Back from "Connect with LinkedIn" (?li_company=connected). */
  autoImportLinkedIn: boolean;
  /** Result of a connect round trip that came back through the URL. */
  notice?: { kind: "ok" | "error"; text: string } | null;
}) {
  const router = useRouter();
  const [view, setView] = useState<"project" | "overview">("project");
  const [projectId, setProjectId] = useState<string | null>(
    initialProjectId && projects.some((p) => p.id === initialProjectId) ? initialProjectId : projects[0]?.id ?? null
  );
  const [importing, setImporting] = useState<ImportState | null>(null);
  const [loading, setLoading] = useState<"facebook" | "linkedin" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const projectLabel = useCallback((id: string) => projects.find((p) => p.id === id)?.label ?? "another project", [projects]);

  const rowsFor = useCallback(
    (pid: string, platform: string) => accounts.filter((a) => a.project_id === pid && a.platform === platform),
    [accounts]
  );

  const statusOf = useCallback(
    (pid: string, key: PlatformKey): ConnectionStatus => {
      const def = byKey(key);
      if (def.mode === "workspace") return "workspace";
      if (rowsFor(pid, key).length > 0) return "connected";
      if (key === "linkedin" && linkedinLogin.pendingApproval) return "pending";
      return "not_connected";
    },
    [rowsFor, linkedinLogin.pendingApproval]
  );

  const selectProject = (id: string) => {
    setProjectId(id);
    setView("project");
    router.replace(`/dashboard/social?project=${id}`, { scroll: false });
  };

  const openImport = useCallback((provider: "facebook" | "linkedin") => {
    setError(null);
    setLoading(provider);
    startTransition(async () => {
      if (provider === "facebook") {
        const result = await refreshFacebookPages();
        if (result?.error) setError(result.error);
        else if (result?.pages) setImporting({ provider, pages: result.pages });
      } else {
        const result = await refreshLinkedInOrgs();
        if (result?.error) setError(result.error);
        else if (result?.orgs) setImporting({ provider, orgs: result.orgs });
      }
      setLoading(null);
    });
  }, []);

  // Returning from the Facebook or LinkedIn login redirect lands here with
  // ?fb=connected / ?li_company=connected — jump straight into the import
  // dialog instead of making the user hunt for it.
  const autoRan = useRef(false);
  useEffect(() => {
    if ((!autoImportFacebook && !autoImportLinkedIn) || autoRan.current) return;
    autoRan.current = true;
    openImport(autoImportFacebook ? "facebook" : "linkedin");
    router.replace(projectId ? `/dashboard/social?project=${projectId}` : "/dashboard/social", { scroll: false });
  }, [autoImportFacebook, autoImportLinkedIn, openImport, router, projectId]);

  const importItems: ImportItem[] = useMemo(() => {
    if (!importing) return [];
    if (importing.provider === "facebook") {
      const warnOf = (missing: string[]) => (missing.length ? `Hasn't granted ${missing.join(", ")}, so Facebook insights fail through this login` : undefined);
      return importing.pages.map((p) => {
        const existing = accounts.find((a) => a.platform === "facebook" && a.external_id === p.page_id);
        const ig = p.instagram_business_account_id;
        // Instagram linked to the Page after it was imported: the Page can be
        // picked again to bring in just its Instagram, on the same project.
        const igMissing =
          existing && ig && !accounts.some((a) => a.platform === "instagram" && a.external_id === ig && a.project_id === existing.project_id);
        const logins = p.logins?.map((l) => ({ id: String(l.slot), label: l.name, warning: warnOf(l.missing) }));
        const bound =
          existing && p.bound
            ? { id: p.bound.slot ? String(p.bound.slot) : null, label: p.bound.name, warning: !p.bound.valid ? "This Page's token no longer works" : warnOf(p.bound.missing) }
            : undefined;
        // An imported Page can also be picked again to choose its login — when
        // two logins reach it, or the one holding it lacks something.
        const relogin = Boolean(existing && logins && (logins.length > 1 || bound?.warning));
        return {
          id: p.page_id,
          name: p.name,
          subtitle: ig ? "Facebook Page + Instagram" : "Facebook Page",
          importedTo: existing ? projectLabel(existing.project_id) : undefined,
          addTo: existing && (igMissing || relogin) ? existing.project_id : undefined,
          addNote: igMissing ? "its Instagram isn't connected yet — select to add it" : relogin ? "select it to change its login" : undefined,
          logins,
          bound,
        };
      });
    }
    return importing.orgs.map((o) => {
      const existing = accounts.find((a) => a.platform === "linkedin" && a.external_id === o.organization_urn);
      return { id: o.organization_urn, name: o.name, subtitle: "LinkedIn Company Page", importedTo: existing ? projectLabel(existing.project_id) : undefined };
    });
  }, [importing, accounts, projectLabel]);

  const saveImport = async (mapping: Record<string, ImportChoice>) => {
    if (!importing) return;
    if (importing.provider === "facebook") {
      // Page ids and the chosen login's slot only — the server re-checks both.
      const chosen = importing.pages
        .filter((p) => mapping[p.page_id])
        .map((p) => {
          const { project, login } = mapping[p.page_id];
          return { project_id: project, page_id: p.page_id, ...(login ? { login_slot: Number(login) } : {}) };
        });
      return saveMappings(JSON.stringify(chosen));
    }
    const chosen = importing.orgs
      .filter((o) => mapping[o.organization_urn])
      .map((o) => ({ project_id: mapping[o.organization_urn].project, org: o }));
    return saveLinkedInMappings(JSON.stringify(chosen));
  };

  const tileFor = (def: PlatformDef, pid: string) => {
    const status = statusOf(pid, def.key);
    const rows = rowsFor(pid, def.key);
    const tileAccounts: TileAccount[] = rows.map((r) => {
      // Facebook/Instagram through a Page: which login's token it runs on, and
      // a warning when that token is dead or lacks a needed permission.
      const owner = accountOwners[r.id];
      const problem = owner
        ? !owner.valid
          ? `Its token (via ${owner.via ?? "an unknown login"}) no longer works. Reconnect that login, or use Import Pages to move this Page to the other login.`
          : owner.missing.length
            ? `Its token comes from ${owner.via ?? "a login"}, which hasn't granted ${owner.missing.join(", ")} — ${def.key === "facebook" ? "Facebook insights for this Page fail (#10)" : "some Instagram features fail"}. Fix: Import Pages → select this Page → choose a login without ⚠, or reconnect ${owner.via ?? "that login"} (the login now asks for it).`
            : undefined
        : undefined;
      return {
        id: r.id,
        label: r.label,
        detail:
          def.key === "tiktok" && tiktokStats[r.id]
            ? `${tiktokStats[r.id]!.followers.toLocaleString()} followers · ${tiktokStats[r.id]!.likes.toLocaleString()} likes`
            : def.key === "youtube" && youtubeSubscribers[r.id] != null
              ? `${youtubeSubscribers[r.id]!.toLocaleString()} subscribers`
              : def.key === "pinterest"
                ? pinterest[r.id]?.board
                  ? `Board: ${pinterest[r.id].board}`
                  : "No board chosen yet"
              : owner?.via
                ? `via ${owner.via}`
                : undefined,
        problem,
        videos: def.key === "tiktok" ? (tiktokStats[r.id]?.videos ?? []) : undefined,
        extra: def.key === "pinterest" ? <PinterestSettings accountId={r.id} board={pinterest[r.id]?.board ?? null} link={pinterest[r.id]?.link ?? null} /> : undefined,
      };
    });

    let note: string | undefined;
    let action: TileAction | null = null;

    if (def.mode === "workspace") {
      note = "Covered for every project by the workspace System User. Connect to verify this client's ad accounts.";
      action = def.connectHref ? { kind: "link", label: "Verify ad access", href: def.connectHref(pid) } : null;
    } else if (def.key === "google_business") {
      note = rows.length
        ? "Reviews, replies and Planner posts go through Socially Snap, one at a time (Google-friendly pace)."
        : "Connect with Google, or reuse the Google sign-in already connected on another project.";
      action = def.connectHref ? { kind: "link", label: rows.length ? "Open Google Business" : "Connect Google Business", href: def.connectHref(pid) } : null;
    } else if (def.key === "youtube") {
      note = rows.length
        ? "Reels from the Planner go up as Shorts. Until Google's YouTube API audit is approved, they upload as private."
        : "Sign in with the Google account that owns the channel (or pick its Brand Account).";
      action = rows.length
        ? { kind: "link", label: "Open YouTube", href: `/dashboard/youtube?project=${pid}` }
        : def.connectHref
          ? { kind: "link", label: "Connect YouTube", href: def.connectHref(pid) }
          : null;
    } else if (def.key === "pinterest") {
      note = rows.length
        ? "A post goes here only when you tick Pinterest on it. While the app is on Trial access, Pins show only to you."
        : "Sign in with this client's Pinterest account.";
      action = def.connectHref ? { kind: "link", label: rows.length ? "Reconnect Pinterest" : "Connect Pinterest", href: def.connectHref(pid) } : null;
    } else if (def.mode === "project_oauth") {
      note = `Authorize ${def.label} for this project.`;
      action = def.connectHref ? { kind: "link", label: rows.length ? "Connect another" : `Connect ${def.label}`, href: def.connectHref(pid) } : null;
    } else if (def.key === "instagram") {
      // Page-linked accounts arrive with the Facebook import; the rest log
      // in with Instagram (each must be an Instagram Tester on the app).
      // The account joins whichever project is picked above — say which, so
      // a second client's account isn't added to the wrong one (2026-10-01).
      const projectName = projectLabel(pid);
      note = `Linked to the client's Facebook Page? It comes in with the Page import. Otherwise log in with Instagram — the account you log in with joins ${projectName}. For another project, pick it above first.`;
      action = { kind: "link", label: `Log in with Instagram for ${projectName}`, href: `/api/dashboard/social/instagram/authorize?project_id=${pid}` };
    } else if (def.loginProvider === "facebook") {
      if (!facebookLogin.connectedAt) {
        note = "Connect your Facebook Business login first.";
        action = { kind: "link", label: "Connect Facebook login", href: "/api/dashboard/social/facebook/authorize" };
      } else {
        note = "Import this client's Page from your Facebook login.";
        action = rows.length
          ? null
          : { kind: "button", label: "Import from Facebook", onClick: () => openImport("facebook"), busy: loading === "facebook" };
      }
    } else if (def.loginProvider === "linkedin") {
      // A personal profile (its own app, own 60-day token) or a Company Page
      // imported from the LinkedIn login above.
      const personalHref = `/api/dashboard/social/linkedin-personal/authorize?project_id=${pid}`;
      if (rows.some((r) => r.external_id.startsWith("urn:li:person:"))) {
        note = "Personal profile connected (reconnect every 60 days).";
        action = { kind: "link", label: "Reconnect personal profile", href: personalHref };
      } else if (!linkedinLogin.connectedAt) {
        note = "Connect your LinkedIn login (Workspace logins, above) to import this client's Company Page.";
        action = { kind: "link", label: "Connect with LinkedIn", href: "/api/dashboard/social/linkedin/authorize" };
      } else {
        note = "Import this client's Company Page from your LinkedIn login.";
        action = rows.length ? null : { kind: "button", label: "Import from LinkedIn", onClick: () => openImport("linkedin"), busy: loading === "linkedin" };
      }
    }

    return <PlatformTile key={def.key} platform={def} status={status} accounts={tileAccounts} note={note} action={action} />;
  };

  const coverage = projectId
    ? PLATFORMS.filter((p) => ["connected", "workspace"].includes(statusOf(projectId, p.key))).length
    : 0;

  return (
    <div className="space-y-8">
      {/* Workspace logins */}
      <section>
        <SectionLabel>Workspace logins</SectionLabel>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <LoginCard
            platform={byKey("facebook")}
            title="Facebook Business login"
            subtitle="Discovers every Page & linked Instagram you admin"
            login={facebookLogin}
            health={facebookHealth}
            primary={{ label: facebookLogin.connectedAt ? "Reconnect" : "Connect with Facebook", href: "/api/dashboard/social/facebook/authorize" }}
            onImport={facebookLogin.connectedAt ? () => openImport("facebook") : undefined}
            importing={loading === "facebook"}
          />
          <LoginCard
            platform={byKey("facebook")}
            title="Second Facebook login"
            subtitle="Another profile with access to client Pages. Import Pages lists both logins' Pages."
            login={facebookLogin2}
            health={facebookHealth2}
            primary={{ label: facebookLogin2.connectedAt ? "Reconnect" : "Connect second profile", href: "/api/dashboard/social/facebook/authorize?slot=2" }}
            onImport={facebookLogin2.connectedAt ? () => openImport("facebook") : undefined}
            importing={loading === "facebook"}
            onRemove={
              facebookLogin2.connectedAt
                ? () =>
                    startTransition(async () => {
                      const res = await removeSecondFacebookLogin();
                      if (res?.error) setError(res.error);
                      else router.refresh();
                    })
                : undefined
            }
            hint={facebookLogin2.connectedAt ? undefined : "Log out of Facebook in this browser first (or use a private window), so Facebook asks which profile to use."}
          />
          <LoginCard
            platform={byKey("linkedin")}
            title="LinkedIn login"
            subtitle="Discovers Company Pages you administer"
            login={linkedinLogin}
            primary={{ label: linkedinLogin.connectedAt ? "Reconnect" : "Connect with LinkedIn", href: "/api/dashboard/social/linkedin/authorize" }}
            onImport={linkedinLogin.connectedAt ? () => openImport("linkedin") : undefined}
            importing={loading === "linkedin"}
            onRemove={
              linkedinLogin.connectedAt
                ? () =>
                    startTransition(async () => {
                      const res = await removeLinkedInLogin();
                      if (res?.error) setError(res.error);
                      else router.refresh();
                    })
                : undefined
            }
            removeConfirm="Remove the LinkedIn login? Its access is revoked at LinkedIn, and the imported Company Pages stop posting until you connect LinkedIn again."
          />
        </div>
        {otherBlocked.map((b) => (
          <p key={b.name} role="alert" className="mt-4 text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">
            <span className="font-semibold">{b.name}: stopped since {pktTime(b.since)}</span> — {b.posts} post{b.posts === 1 ? "" : "s"} on hold ({b.accounts}). Reconnect it below.
          </p>
        ))}
        {otherApps.length > 0 && (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 mt-4">
            {otherApps.map((app) => (
              <a key={app.key} href={app.href} className="group">
                <Card className="p-4 flex items-center justify-between gap-3 transition-colors group-hover:border-ink/25">
                  <div>
                    <p className="font-semibold text-small">{app.title}</p>
                    <p className="text-tag text-ink-subtle mt-0.5">{app.detail} · managed in its own app</p>
                  </div>
                  <ArrowUpRight className="size-4 text-ink-subtle" aria-hidden />
                </Card>
              </a>
            ))}
          </div>
        )}
        {error && (
          <p className="mt-4 text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">{error}</p>
        )}
        {notice && (
          <p
            className={`mt-4 text-small rounded-lg px-4 py-3 border ${
              notice.kind === "ok" ? "text-ink bg-forest/10 border-forest/30" : "text-red-700 bg-red-500/10 border-red-600/20"
            }`}
          >
            {notice.text}
          </p>
        )}
      </section>

      {/* Project connections */}
      <section>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-4">
          <SectionLabel className="mb-0">Client connections</SectionLabel>
          <div className="inline-flex rounded-xl border border-ink/10 bg-white/70 p-1" role="tablist">
            <ViewTab active={view === "project"} onClick={() => setView("project")} icon={LayoutGrid} label="By project" />
            <ViewTab active={view === "overview"} onClick={() => setView("overview")} icon={Rows3} label="All projects" />
          </div>
        </div>

        {projects.length === 0 ? (
          <Card className="p-8 text-center text-small text-ink-muted">Add a project on a client page to start connecting accounts.</Card>
        ) : view === "overview" ? (
          <ConnectionsMatrix projects={projects} statusOf={statusOf} onOpen={selectProject} />
        ) : (
          <>
            {/* relative z-20: the glass card's backdrop-filter makes its own
                stacking context, so without lifting the whole card the
                project dropdown opens *under* the platform tiles below. */}
            <Card className="relative z-20 p-4 sm:p-5 mb-5">
              <div className="flex flex-wrap items-center gap-4">
                <ProjectCombobox
                  className="flex-1 min-w-64"
                  options={projects.map((p) => ({
                    id: p.id,
                    label: p.label,
                    search: p.client,
                    meta: `${PLATFORMS.filter((pl) => ["connected", "workspace"].includes(statusOf(p.id, pl.key))).length}/${PLATFORMS.length}`,
                  }))}
                  value={projectId}
                  onChange={selectProject}
                />
                <div className="flex items-center gap-3">
                  <div className="relative size-12">
                    <svg viewBox="0 0 36 36" className="size-12 -rotate-90">
                      <circle cx="18" cy="18" r="15.5" fill="none" className="stroke-ink/10" strokeWidth="3.5" />
                      <circle
                        cx="18"
                        cy="18"
                        r="15.5"
                        fill="none"
                        className="stroke-forest transition-all duration-500"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        strokeDasharray={`${(coverage / PLATFORMS.length) * 97.4} 97.4`}
                      />
                    </svg>
                    <span className="absolute inset-0 flex items-center justify-center text-tag font-semibold tabular-nums">
                      {coverage}/{PLATFORMS.length}
                    </span>
                  </div>
                  <div>
                    <p className="text-small font-medium">Platforms ready</p>
                    <p className="text-tag text-ink-subtle">for this project</p>
                  </div>
                </div>
              </div>
            </Card>

            {projectId && <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{PLATFORMS.map((def) => tileFor(def, projectId))}</div>}
          </>
        )}

        {clientsMissingProject.length > 0 && (
          <p className="mt-4 text-tag text-ink-subtle">
            Not listed (no project yet): {clientsMissingProject.join(", ")} — add a project on their client page.
          </p>
        )}
      </section>

      <AdvancedSection projects={projects} onDiscovered={setImporting} />

      {importing && (
        <ImportModal
          title={importing.provider === "facebook" ? "Import Facebook Pages" : "Import LinkedIn Pages"}
          description={
            importing.provider === "facebook"
              ? "Pick the Pages to bring in. A linked Instagram Business account is imported alongside its Page."
              : "Pick the Company Pages to bring in and assign each to a project."
          }
          items={importItems}
          projects={projects}
          defaultProjectId={projectId}
          onSave={saveImport}
          onClose={() => setImporting(null)}
        />
      )}
    </div>
  );
}

function SectionLabel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("font-mono uppercase text-tag tracking-widest text-ink-subtle mb-3", className)}>{children}</p>;
}

function ViewTab({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-small font-medium transition-all",
        active ? "bg-ink text-cloud shadow-sm" : "text-ink-muted hover:text-ink"
      )}
    >
      <Icon className="size-4" aria-hidden />
      {label}
    </button>
  );
}

function LoginCard({
  platform,
  title,
  subtitle,
  login,
  health,
  primary,
  onImport,
  importing,
  onRemove,
  removeConfirm = "Remove this Facebook login? Pages already imported through it keep posting.",
  hint,
}: {
  platform: PlatformDef;
  title: string;
  subtitle: string;
  login: WorkspaceLogin;
  /** Pages it serves and whether Meta has it blocked (Facebook logins). */
  health?: LoginHealth;
  primary?: { label: string; href: string };
  onImport?: () => void;
  importing: boolean;
  onRemove?: () => void;
  /** The confirm question shown before onRemove runs. */
  removeConfirm?: string;
  hint?: string;
}) {
  const expiresSoon = Boolean(login.expiresSoon);
  // Fixed locale + zone so server and browser render the same string (no hydration mismatch).
  const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Karachi" });

  let status: ConnectionStatus = login.connectedAt ? "connected" : "not_connected";
  let pillLabel: string | undefined;
  if (!login.connectedAt && login.pendingApproval) status = "pending";
  if (login.connectedAt && expiresSoon) {
    status = "pending";
    pillLabel = "Expires soon";
  }
  const broken = Boolean(login.connectedAt && health?.broken);
  const blocked = login.connectedAt ? health?.blocked : null;
  // The details sit behind a small warning sign — hover or click opens them
  // above the card (Shoaib, 2026-10-31: nothing written inside the card).
  const issue = broken ? (
    <>
      <span className="font-semibold text-red-700">Meta has stopped this login{blocked ? ` since ${pktTime(blocked.since)}` : ""}</span>
      {blocked ? ` — ${blocked.posts} post${blocked.posts === 1 ? "" : "s"} on hold: ${blocked.accounts}.` : "."}
      {" "}Make sure {login.accountName ?? "this profile"} still has its role on the app (or has passed any security check at facebook.com), then press Reconnect and select all Pages. Held posts go out by themselves.
    </>
  ) : blocked ? (
    <>
      {blocked.posts} post{blocked.posts === 1 ? "" : "s"} held since {pktTime(blocked.since)} ({blocked.accounts}). This login works now, so they go out on the next runs. Nothing to do.
    </>
  ) : login.connectedAt && health?.missing?.length ? (
    <>
      <span className="font-semibold">This login hasn&apos;t granted {health.missing.join(", ")}.</span> Pages whose token comes from it can&apos;t do
      everything (without pages_read_user_content, Facebook insights fail). Press Reconnect — the login now asks for it — and keep every
      permission ticked.
    </>
  ) : null;

  return (
    <Card className={cn("p-5", broken && "border-red-600/40")}>
      <div className="flex items-start gap-4">
        <PlatformChip platform={platform} />
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{title}</p>
            {broken ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-red-600/30 bg-red-500/10 px-2.5 py-1 text-tag font-medium text-red-700 whitespace-nowrap">
                <span className="size-1.5 rounded-full bg-red-600" aria-hidden />
                Reconnect needed
              </span>
            ) : blocked ? (
              <StatusPill status="pending" label="Posts retrying" />
            ) : login.connectedAt && health?.missing?.length ? (
              <StatusPill status="pending" label="Permission missing" />
            ) : (
              <StatusPill status={status} label={pillLabel} />
            )}
            {issue && <IssuePopover tone={broken ? "error" : "warning"}>{issue}</IssuePopover>}
          </div>
          <p className="text-tag text-ink-subtle mt-1">{subtitle}</p>
          <p className="text-small text-ink-muted mt-2">
            {login.connectedAt
              ? `${login.accountName ? `${login.accountName} · ` : ""}${health && health.pages ? `${health.pages} Page${health.pages === 1 ? "" : "s"} · ` : ""}Connected ${fmt(login.connectedAt)}${login.expiresAt ? ` · valid until ${fmt(login.expiresAt)}` : ""}`
              : login.pendingApproval
                ? "Waiting on the platform's API access review."
                : "Not connected yet."}
          </p>
          {hint && <p className="text-tag text-ink-subtle mt-1">{hint}</p>}
          <div className="flex flex-wrap gap-2 mt-4">
            {onImport && (
              <button type="button" onClick={onImport} disabled={importing} className={buttonStyles.primary}>
                {importing && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
                Import Pages
              </button>
            )}
            {primary && (
              <a href={primary.href} className={buttonStyles.secondary}>
                {primary.label}
                <ArrowUpRight className="size-4" aria-hidden />
              </a>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(removeConfirm)) onRemove();
                }}
                className={buttonStyles.danger}
              >
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

function AdvancedSection({
  projects,
  onDiscovered,
}: {
  projects: ProjectOption[];
  onDiscovered: (state: ImportState) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const pasteConnect = (provider: "facebook" | "linkedin") => (formData: FormData) => {
    setError(null);
    startTransition(async () => {
      if (provider === "facebook") {
        const result = await connectFacebook(formData);
        if (result?.error) setError(result.error);
        else if (result?.pages) onDiscovered({ provider, pages: result.pages });
      } else {
        const result = await connectLinkedIn(formData);
        if (result?.error) setError(result.error);
        else if (result?.orgs) onDiscovered({ provider, orgs: result.orgs });
      }
    });
  };

  return (
    <details className="group rounded-2xl border border-ink/10 bg-white/50">
      <summary className="flex items-center justify-between gap-3 cursor-pointer list-none px-5 py-4">
        <span className="flex items-center gap-3">
          <Settings2 className="size-4 text-ink-subtle" aria-hidden />
          <span>
            <span className="block text-small font-medium">Advanced</span>
            <span className="block text-tag text-ink-subtle">Manual tokens & accounts not reachable through a login</span>
          </span>
        </span>
        <ChevronDown className="size-4 text-ink-subtle transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="px-5 pb-6 pt-2 space-y-8 border-t border-ink/10">
        <div className="grid gap-6 md:grid-cols-2 pt-4">
          <PasteForm
            label="Facebook User Access Token"
            hint="Graph API Explorer token with pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish."
            placeholder="EAAG…"
            action={pasteConnect("facebook")}
            pending={pending}
          />
          <PasteForm
            label="LinkedIn Member Access Token"
            hint="From your LinkedIn app's OAuth Token Generator, with r_organization_admin and w_organization_social."
            placeholder="AQV…"
            action={pasteConnect("linkedin")}
            pending={pending}
          />
        </div>
        {error && <p className="text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">{error}</p>}
        <div>
          <p className="text-small font-medium mb-1">Add an account manually</p>
          <p className="text-tag text-ink-subtle mb-4">For an Instagram account not linked to a Facebook Page, or a LinkedIn fallback.</p>
          <ManualAccountForm projects={projects} />
        </div>
      </div>
    </details>
  );
}

function PasteForm({
  label,
  hint,
  placeholder,
  action,
  pending,
}: {
  label: string;
  hint: string;
  placeholder: string;
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  return (
    <form action={action} className="space-y-2">
      <label className="block text-small font-medium">{label}</label>
      <div className="flex gap-2">
        <input name="token" placeholder={placeholder} className={inputClasses} />
        <button type="submit" disabled={pending} className={buttonStyles.primary}>
          {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
          Connect
        </button>
      </div>
      <p className="text-tag text-ink-subtle">{hint}</p>
    </form>
  );
}
