"use client";

import { useState, useTransition } from "react";
import { ArrowUpRight, Download, LoaderCircle, Trash2 } from "lucide-react";
import { removeAccount } from "@/lib/dashboard/actions/social";
import { buttonStyles } from "@/components/dashboard/ui";
import { cn } from "@/lib/utils";
import type { ConnectionStatus, PlatformDef } from "@/lib/social-platforms";
import { PlatformChip, StatusPill } from "./platform-ui";
import IssuePopover from "./IssuePopover";

/** `problem`: what's wrong with this account's connection (its token's login
 *  lacks a permission, or the token is dead) — behind a warning sign. */
export type TikTokVideo = { id: string; title?: string; cover_image_url?: string; share_url?: string };

/** `videos`: the account's latest TikTok videos (TikTok's video.list scope),
 *  shown as a thumbnail strip under the account. Undefined for other platforms. */
export type TileAccount = { id: string; label: string; detail?: string; problem?: string; videos?: TikTokVideo[]; extra?: React.ReactNode };

export type TileAction =
  | { kind: "link"; label: string; href: string }
  | { kind: "button"; label: string; onClick: () => void; busy?: boolean }
  | { kind: "disabled"; label: string };

export default function PlatformTile({
  platform,
  status,
  accounts,
  note,
  action,
}: {
  platform: PlatformDef;
  status: ConnectionStatus;
  accounts: TileAccount[];
  note?: string;
  action: TileAction | null;
}) {
  return (
    <div
      className={cn(
        "group relative flex flex-col gap-4 rounded-2xl border bg-white/70 p-5 transition-all hover:shadow-lg hover:shadow-ink/5 hover:-translate-y-0.5",
        status === "connected" ? "border-forest/25" : "border-ink/10"
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <PlatformChip platform={platform} />
          <div className="min-w-0">
            <p className="font-semibold leading-tight">{platform.label}</p>
            <p className="text-tag text-ink-subtle mt-0.5 truncate">{platform.tagline}</p>
          </div>
        </div>
        <StatusPill status={status} />
      </div>

      <div className="flex-1 min-h-12">
        {accounts.length > 0 ? (
          <ul className="space-y-1.5">
            {accounts.map((a) => (
              <AccountRow key={a.id} account={a} />
            ))}
          </ul>
        ) : (
          <p className="text-small text-ink-muted leading-relaxed">{note}</p>
        )}
        {accounts.length > 0 && note && <p className="text-tag text-ink-subtle mt-2">{note}</p>}
      </div>

      {action && <TileActionButton action={action} />}
    </div>
  );
}

function AccountRow({ account }: { account: TileAccount }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <li className="rounded-lg bg-ink/[0.03] px-3 py-2">
      <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-2 min-w-0">
        <span className="flex items-center justify-center size-6 rounded-full bg-white border border-ink/10 text-tag font-semibold shrink-0">
          {account.label.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0">
          <span className="block text-small font-medium truncate">{account.label}</span>
          {account.detail && <span className="block text-tag text-ink-subtle truncate">{account.detail}</span>}
        </span>
        {account.problem && <IssuePopover tone="error">{account.problem}</IssuePopover>}
      </span>
      {confirming ? (
        <span className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={pending}
            onClick={() => startTransition(() => removeAccount(account.id))}
            className="rounded-md px-2 py-1 text-tag font-medium text-red-700 hover:bg-red-500/10"
          >
            {pending ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : "Remove"}
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="rounded-md px-2 py-1 text-tag text-ink-muted hover:bg-ink/5">
            Keep
          </button>
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          aria-label={`Disconnect ${account.label}`}
          className="p-1 text-ink-subtle opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-red-700 transition-all"
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
      )}
      </div>
      {account.videos && <VideoStrip videos={account.videos} />}
      {account.extra}
    </li>
  );
}

function VideoStrip({ videos }: { videos: TikTokVideo[] }) {
  if (!videos.length) return <p className="mt-2 text-tag text-ink-subtle">No videos on this account yet.</p>;
  return (
    <div className="mt-2">
      <p className="text-tag text-ink-subtle mb-1">Latest videos</p>
      <ul className="flex gap-1.5 overflow-x-auto">
        {videos.map((v) => (
          <li key={v.id} className="shrink-0">
            <a
              href={v.share_url}
              target="_blank"
              rel="noopener noreferrer"
              title={v.title || "TikTok video"}
              aria-label={v.title || "TikTok video"}
              className="block w-12 aspect-[9/16] overflow-hidden rounded-md bg-ink/10"
            >
              {v.cover_image_url && <VideoCover src={v.cover_image_url} />}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Decorative cover (the link carries the title). A cover TikTok won't serve
 *  is dropped, leaving the grey box. The page is server-rendered, so the image
 *  can fail before React hydrates and onError never fires; the ref check on
 *  mount catches that case too. */
function VideoCover({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- TikTok CDN cover, short-lived signed URL
    <img
      ref={(img) => {
        if (img && img.complete && img.naturalWidth === 0) setFailed(true);
      }}
      src={src}
      alt=""
      className="size-full object-cover"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

function TileActionButton({ action }: { action: TileAction }) {
  const base = cn(buttonStyles.secondary, "w-full");
  if (action.kind === "link") {
    return (
      <a href={action.href} className={base}>
        {action.label}
        <ArrowUpRight className="size-4" aria-hidden />
      </a>
    );
  }
  if (action.kind === "button") {
    return (
      <button type="button" onClick={action.onClick} disabled={action.busy} className={base}>
        {action.busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Download className="size-4" aria-hidden />}
        {action.label}
      </button>
    );
  }
  return (
    <button type="button" disabled className={cn(base, "cursor-not-allowed")}>
      {action.label}
    </button>
  );
}
