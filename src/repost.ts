// "Post updated list": a reply to the day's Discord post with today's chores as they stand now, after replacements and hand
// reassignments. An Operator asks for it on Today's chores; the job sends it. Only members no earlier post or reply of the
// day mentioned are pinged, so nobody is pinged twice for the same day. Kept as chores_events rows (kind list.discord_*),
// like a hand reassignment's reply, so it needs no new table.
import { installationId, type Database } from "./http.ts";

export const listPending = "list.discord_pending";
export const listSending = "list.discord_sending";
/** An updated list in flight: asked for, or being sent. A second one waits until it is done. */
export const listInFlight = [listPending, listSending] as const;

export type ListRun = { readonly pass: string; readonly createdMs: number; readonly discordState: string };
export type ListRow = { readonly memberId: string | null; readonly createdMs: number; readonly status: string };
export type ListEvent = { readonly kind: string; readonly detail: string | null; readonly createdMs: number };

/** The day's Discord events that may have mentioned someone, and every updated list: hand-reassignment replies and lists. */
export function mentionEvents(db: Database, date: string) {
  return db.prepare("SELECT kind,detail_json AS detail,created_ms AS createdMs FROM chores_events WHERE installation_id=? AND (kind IN ('reassign.slot.discord_sent','reassign.slot.discord_uncertain') OR kind LIKE 'list.discord_%') AND json_extract(detail_json,'$.date')=?")
    .bind(installationId, date).all<ListEvent>();
}

const parse = (detail: string | null) => { try { return JSON.parse(detail ?? "{}") as { to?: string; sentMs?: number }; } catch { return {}; } };

/**
 * Who the day's posts have already mentioned. A post Discord did not confirm counts as sent, so a member is never pinged
 * twice. The assignment post mentioned the rows it made, the replacement reply the replacements it made, a hand
 * reassignment's reply its new holder, and an updated list everyone holding a row made before it was sent.
 */
export function mentionedBefore(runs: readonly ListRun[], rows: readonly ListRow[], events: readonly ListEvent[]): Set<string> {
  const out = new Set<string>();
  const posted = (state: string) => state === "sent" || state === "uncertain";
  for (const run of runs) {
    if (!posted(run.discordState)) continue;
    for (const row of rows) if (row.memberId && row.createdMs === run.createdMs && (run.pass === "assign" || row.status === "replacement" || row.status === "reassigned")) out.add(row.memberId);
  }
  for (const event of events) {
    const detail = parse(event.detail);
    if (event.kind.startsWith("reassign.slot.") && detail.to) out.add(detail.to);
    if ((event.kind === "list.discord_sent" || event.kind === "list.discord_uncertain") && typeof detail.sentMs === "number") {
      for (const row of rows) if (row.memberId && row.createdMs <= detail.sentMs) out.add(row.memberId);
    }
  }
  return out;
}

/** The latest updated list of the day, for the Discord line on Today's chores. */
export function latestList(events: readonly ListEvent[]): { state: "pending" | "sent" | "uncertain" | "failed" | "skipped"; atMs: number } | null {
  const lists = events.filter((event) => event.kind.startsWith("list.discord_")).sort((a, b) => b.createdMs - a.createdMs);
  const last = lists[0];
  if (!last) return null;
  const suffix = last.kind.slice("list.discord_".length);
  const state = suffix === "sending" ? "pending" : suffix as "pending" | "sent" | "uncertain" | "failed" | "skipped";
  return { state, atMs: state === "sent" ? parse(last.detail).sentMs ?? last.createdMs : last.createdMs };
}
