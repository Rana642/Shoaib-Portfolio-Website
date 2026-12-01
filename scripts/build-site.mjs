// Builds ONLY the public website (adsbyshoaib.com) as static files for Cloudflare.
//
// The repo is one Next.js app: website + dashboard + API + portal. Cloudflare serves
// the website; everything else stays on the admin host (admin.adsbyshoaib.com), and
// the Cloudflare Worker (cloudflare/worker.js) forwards those paths there.
//
// This script DELETES the non-website routes before building, so it only runs on a
// throwaway checkout: Cloudflare's build machine, or a copy (pass --in-copy-ok).
// Output: ./out (static HTML/CSS/JS), served by wrangler.jsonc's assets.
import { rmSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";

const onCloudflare = process.env.CF_PAGES === "1" || process.env.WORKERS_CI === "1";
if (!onCloudflare && !process.argv.includes("--in-copy-ok")) {
  console.error("build-site deletes the dashboard/API routes before building.\nRun it only on Cloudflare's build machine or in a throwaway copy (--in-copy-ok).");
  process.exit(1);
}

// Everything under app/ that is not the public website.
const notWebsite = [
  "app/api", "app/dashboard", "app/portal", "app/studio", "app/agreement", "app/intake",
  "app/invoice", "app/kb-upload", "app/onboarding", "app/planner-upload", "app/proposal",
  "app/report", "app/.well-known", "app/(marketing)/pay", "proxy.ts",
];
for (const p of notWebsite) if (existsSync(p)) rmSync(p, { recursive: true, force: true });

execSync("npx next build --webpack", { stdio: "inherit", env: { ...process.env, SITE_EXPORT: "1" } });
