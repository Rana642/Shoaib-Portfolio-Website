import { fail } from "@/lib/drive-backup/server";

// Google's error text stays in our logs; the caller only learns the status.
export async function logDriveError(action: string, res: Response): Promise<Response> {
  const detail = await res.text().catch(() => "");
  console.error(`drive backup ${action} failed (${res.status}): ${detail.slice(0, 300)}`);
  return fail(502, `Google Drive refused the ${action} (${res.status}). Try again later.`);
}
