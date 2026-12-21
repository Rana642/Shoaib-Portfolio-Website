"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { LoaderCircle, Plus } from "lucide-react";
import { Card, buttonStyles, inputClasses, labelClasses } from "@/components/dashboard/ui";
import { addBusiness } from "@/lib/portal/business-actions";
import { MAX_BUSINESSES } from "@/lib/portal/business-rules";
import { orNoAnswer } from "@/lib/portal/no-answer";
import { cn } from "@/lib/utils";

/** The Owner's businesses and the form that adds one. */
export default function AddBusiness({
  businesses,
  activeId,
  links,
}: {
  businesses: { id: string; name: string }[];
  activeId: string | null;
  /** Screens where the new business's accounts are connected. */
  links: { href: string; label: string }[];
}) {
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const full = businesses.length >= MAX_BUSINESSES;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      setAdded(null);
      // The action's reply already carries the refreshed list and switcher.
      const res = await orNoAnswer(() => addBusiness({ name, website }), "The site didn't answer. Reload this page to see whether the business was added before you try again.");
      if ("error" in res) return setError(res.error);
      setAdded(res.name);
      setName("");
      setWebsite("");
    });
  };

  return (
    <div className="mt-8 space-y-6 max-w-3xl">
      <Card variant="solid" className="p-5 md:p-6">
        <h2 className="font-medium">
          Your businesses ({businesses.length} of {Math.max(MAX_BUSINESSES, businesses.length)})
        </h2>
        {businesses.length === 0 ? (
          <p className="text-small text-ink-muted mt-2">None yet. Add your first one below.</p>
        ) : (
          <ul className="mt-3 divide-y divide-ink/5 border-t border-ink/5">
            {businesses.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-x-3 py-3">
                <span className="font-medium break-words min-w-0">{b.name}</span>
                {b.id === activeId && <span className="text-small text-ink-muted">Showing now</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {added && (
        <div role="status" className="text-small text-ink bg-forest/10 border border-forest/30 rounded-lg px-4 py-3">
          <p className="break-words">
            {added} is added, and the portal is now showing it.{links.length > 0 && " Connect its accounts next:"}
          </p>
          {links.length > 0 && (
            <ul className="flex flex-wrap gap-x-5">
              {links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="inline-flex items-center min-h-11 font-medium underline underline-offset-4">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Card variant="solid" className="p-5 md:p-6">
        <h2 className="font-medium">Add a business</h2>
        {full ? (
          <p className="text-small text-ink-muted mt-2">You&apos;ve reached the most you can add here. Ask me if you need another.</p>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-4">
            <div>
              <label htmlFor="business-name" className={labelClasses}>
                Business name
              </label>
              <input id="business-name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="organization" className={inputClasses} />
            </div>
            <div>
              <label htmlFor="business-website" className={labelClasses}>
                Website (optional)
              </label>
              <input id="business-website" value={website} onChange={(e) => setWebsite(e.target.value)} maxLength={200} inputMode="url" autoCapitalize="none" autoComplete="url" className={inputClasses} />
            </div>
            {error && (
              <p role="alert" className="text-small text-red-700 bg-red-500/10 border border-red-600/20 rounded-lg px-4 py-3">
                {error}
              </p>
            )}
            <button type="submit" disabled={pending} className={cn(buttonStyles.primary, "min-h-11")}>
              {pending ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
              Add business
            </button>
            <p className="text-small text-ink-muted">To rename or remove a business later, ask me.</p>
          </form>
        )}
      </Card>
    </div>
  );
}
