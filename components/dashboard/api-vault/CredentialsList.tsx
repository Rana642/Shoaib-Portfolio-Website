"use client";

import { useState, useTransition } from "react";
import { Eye, EyeOff, Copy, Check, Pencil, Plus, Trash2, LoaderCircle, Power } from "lucide-react";
import {
  revealCredential,
  deleteCredential,
  setCredentialActive,
} from "@/lib/dashboard/actions/api-vault";
import { orNoAnswer, orNoAnswerWithin } from "@/lib/portal/no-answer";
import { Card, buttonStyles } from "@/components/dashboard/ui";
import { API_SERVICE_PRESETS, type ApiCredential, type ApiServicePreset } from "@/lib/dashboard/types";
import CredentialModal, { NOT_LOADED } from "./CredentialModal";

type ListedCredential = Omit<ApiCredential, "fields"> & { fieldNames: string[] };

function serviceLabel(value: string): string {
  return API_SERVICE_PRESETS.find((p) => p.value === value)?.label ?? value;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      aria-label="Copy value"
      className="text-ink-subtle hover:text-ink transition-colors p-1"
    >
      {copied ? <Check className="size-3.5 text-green-700" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
    </button>
  );
}

function CredentialCard({ cred, onChanged }: { cred: ListedCredential; onChanged?: () => void }) {
  const [, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [revealed, setRevealed] = useState<{ name: string; value: string }[] | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [busy, setBusy] = useState(false);

  const toggleReveal = async () => {
    if (revealed) {
      setRevealed(null);
      return;
    }
    setRevealError(null);
    setRevealing(true);
    const result = await orNoAnswerWithin(15_000, () => revealCredential(cred.id), NOT_LOADED);
    setRevealing(false);
    if ("error" in result) setRevealError(result.error);
    else setRevealed(result);
  };

  const onDelete = () => {
    if (!confirm(`Delete "${cred.label}"? This can't be undone.`)) return;
    setBusy(true);
    startTransition(async () => {
      setRevealError(null);
      const result = await orNoAnswer(() => deleteCredential(cred.id));
      setBusy(false);
      if ("error" in result && result.error) return setRevealError(result.error);
      onChanged?.();
    });
  };

  return (
    <>
      <Card className={`p-5 ${!cred.is_active ? "opacity-60" : ""}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium">{cred.label}</p>
            <div className="flex items-center gap-2 mt-1">
              <span className="font-mono uppercase text-tag tracking-widest text-ink-subtle">
                {serviceLabel(cred.service)}
              </span>
              {!cred.is_active && (
                <span className="text-tag text-ink-subtle border border-ink/15 rounded-full px-2 py-0.5">Inactive</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                startTransition(async () => {
                  setRevealError(null);
                  const result = await orNoAnswer(() => setCredentialActive(cred.id, !cred.is_active));
                  if ("error" in result && result.error) return setRevealError(result.error);
                  onChanged?.();
                })
              }
              aria-label={cred.is_active ? "Mark inactive" : "Mark active"}
              title={cred.is_active ? "Mark inactive" : "Mark active"}
              className="text-ink-subtle hover:text-ink transition-colors p-1.5"
            >
              <Power className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setEditing(true)}
              aria-label={`Edit ${cred.label}`}
              className="text-ink-subtle hover:text-ink transition-colors p-1.5"
            >
              <Pencil className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={onDelete}
              disabled={busy}
              aria-label={`Delete ${cred.label}`}
              className="text-ink-subtle hover:text-red-700 transition-colors p-1.5"
            >
              {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Trash2 className="size-4" aria-hidden />}
            </button>
          </div>
        </div>

        <div className="mt-4 space-y-1.5">
          {cred.fieldNames.length === 0 ? (
            <p className="text-small text-ink-subtle">No fields saved.</p>
          ) : (
            cred.fieldNames.map((name) => {
              const rv = revealed?.find((r) => r.name === name);
              return (
                <div key={name} className="flex items-center gap-2 text-small">
                  <span className="text-ink-subtle font-mono w-32 shrink-0 truncate" title={name}>
                    {name}
                  </span>
                  <span className="font-mono flex-1 truncate">{rv ? rv.value : "••••••••••••"}</span>
                  {rv && <CopyButton text={rv.value} />}
                </div>
              );
            })
          )}
        </div>

        {revealError && <p className="text-small text-red-700 mt-2">{revealError}</p>}

        {cred.notes && <p className="text-small text-ink-muted mt-3 whitespace-pre-wrap">{cred.notes}</p>}

        <div className="mt-4">
          <button
            type="button"
            onClick={toggleReveal}
            disabled={revealing}
            className={`${buttonStyles.secondary} !py-1.5 !px-3 text-small`}
          >
            {revealing ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
            ) : revealed ? (
              <EyeOff className="size-3.5" aria-hidden />
            ) : (
              <Eye className="size-3.5" aria-hidden />
            )}
            {revealed ? "Hide values" : "Reveal values"}
          </button>
        </div>
      </Card>

      {editing && <CredentialModal editing={cred} onSaved={onChanged} onClose={() => setEditing(false)} />}
    </>
  );
}

/** A service with no key saved yet: one click opens the form for it. */
function EmptySlot({ preset, ready, onChanged }: { preset: ApiServicePreset; ready: boolean; onChanged?: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Card className="p-5 flex items-center justify-between gap-3 border-dashed">
        <div>
          <p className="font-medium">{preset.slotName}</p>
          <p className="text-small text-ink-subtle mt-1">{preset.label}</p>
        </div>
        <button
          type="button"
          onClick={() => setAdding(true)}
          disabled={!ready}
          aria-label={`Add ${preset.slotName} key`}
          className={`${buttonStyles.secondary} !py-1.5 !px-3 text-small shrink-0`}
        >
          <Plus className="size-3.5" aria-hidden /> Add key
        </button>
      </Card>

      {adding && <CredentialModal initialService={preset.value} onSaved={onChanged} onClose={() => setAdding(false)} />}
    </>
  );
}

/** `onChanged` reloads the list after a change — it lives inside the
 *  unlocked Password Vault, which loads it client-side (no page refresh). */
export default function CredentialsList({
  credentials,
  ready,
  onChanged,
}: {
  credentials: ListedCredential[];
  ready: boolean;
  onChanged?: () => void;
}) {
  const isPaid = (service: string) => Boolean(API_SERVICE_PRESETS.find((p) => p.value === service)?.paid);
  const emptySlots = API_SERVICE_PRESETS.filter((p) => p.slotName && !credentials.some((c) => c.service === p.value));
  const groups = [
    { title: "Paid APIs", hint: "Charged per call or message.", items: credentials.filter((c) => isPaid(c.service)), slots: emptySlots },
    {
      title: "Free APIs",
      hint: "No charge for the API calls themselves.",
      items: credentials.filter((c) => !isPaid(c.service)),
      slots: [],
    },
  ].filter((g) => g.items.length + g.slots.length > 0);

  return (
    <div className="space-y-8">
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <div className="flex items-baseline gap-3 mb-3">
            <h3 className="font-medium">
              {group.title} <span className="text-ink-subtle font-normal">({group.items.length})</span>
            </h3>
            <p className="text-small text-ink-subtle">{group.hint}</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {group.items.map((cred) => (
              <CredentialCard key={cred.id} cred={cred} onChanged={onChanged} />
            ))}
            {group.slots.map((preset) => (
              <EmptySlot key={preset.value} preset={preset} ready={ready} onChanged={onChanged} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
