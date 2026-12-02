import "server-only";
import { db } from "../dashboard/db";
import { chooseLink, platformNumbers } from "../socially-snap/link";

/**
 * Remove a number from the dashboard: its chats, messages, quick replies and broadcasts go with it
 * (cascade). Every number is connected in Socially Snap, so nothing changes on Meta's side here;
 * disconnect it in Socially Snap too, or its next message links it again.
 */
export async function removeWhatsAppNumber(accountId: string) {
  const { data: acc } = await db.from("wa_accounts").select("id").eq("id", accountId).maybeSingle();
  if (!acc) return { error: "Number not found." };
  const { error } = await db.from("wa_accounts").delete().eq("id", accountId);
  if (error) return { error: error.message };
  return { ok: true, unsubscribed: false };
}

/**
 * Link a number that was connected in the Socially Snap dashboard to a hotel here. The ids come from
 * Socially Snap's own list (never typed), and the row holds no Meta token: sends, templates and
 * broadcasts for it go through the API, and its chats reach this inbox as platform events.
 */
export async function linkSociallySnapNumber(raw: { phone_number_id?: unknown; project_id?: unknown; label?: unknown }): Promise<{ ok: true; display: string } | { error: string }> {
  let available;
  try {
    available = await platformNumbers();
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Couldn't reach Socially Snap." };
  }
  const chosen = chooseLink(raw, available);
  if ("error" in chosen) return chosen;
  const { number, projectId, label } = chosen.value;

  const { data: project } = await db.from("client_projects").select("id").eq("id", projectId).maybeSingle();
  if (!project) return { error: "That hotel doesn't exist." };

  const { data: existing } = await db.from("wa_accounts").select("id, via_socially_snap, project_id").eq("phone_number_id", number.phoneNumberId).maybeSingle();
  // A number this site already holds with its own token is never turned into a linked one here.
  if (existing && !existing.via_socially_snap) return { error: "This site already has that number with its own Meta token. It stays as it is." };
  // Moving a linked number to another hotel would move its whole chat history to that client's portal.
  if (existing?.project_id && existing.project_id !== projectId) return { error: "That number is already linked to another hotel. Unlink it first." };

  const row = {
    phone_number_id: number.phoneNumberId,
    waba_id: number.wabaId,
    display_phone: number.displayPhone || null,
    label: label ?? number.name,
    project_id: projectId,
    via_socially_snap: true,
  };
  const { error } = existing
    ? await db.from("wa_accounts").update(row).eq("id", existing.id)
    : await db.from("wa_accounts").insert(row);
  if (error) {
    console.error("linkSociallySnapNumber: save failed", error.code ?? "");
    return { error: "Couldn't save the link." };
  }
  return { ok: true, display: number.displayPhone || number.phoneNumberId };
}
