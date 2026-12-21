import AddBusiness from "@/components/portal/AddBusiness";
import { activeProject } from "@/lib/portal/active-project";
import { requirePortalFeature } from "@/lib/portal/auth";
import { portalSections } from "@/lib/portal/sections";

export const dynamic = "force-dynamic";
export const metadata = { title: "Businesses" };

/** The Owner's businesses, and a form to add one (lib/portal/business-actions.ts). */
export default async function PortalBusinessesPage() {
  const ctx = await requirePortalFeature("businesses");
  const { projects, active } = await activeProject(ctx);
  const connect = (["facebook", "linkedin", "google_business"] as const).filter((f) => ctx.features.includes(f));
  const links = portalSections([...connect]).flatMap((s) => s.groups[0].items.map(({ href, label }) => ({ href, label })));
  return (
    <>
      <h1 className="font-serif italic text-h2">Businesses</h1>
      <p className="text-body text-ink-muted mt-2 max-w-2xl">
        Each business has its own planner and its own connected accounts. Switch between them at the top of the menu.
      </p>
      <AddBusiness businesses={projects} activeId={active?.id ?? null} links={links} />
    </>
  );
}
