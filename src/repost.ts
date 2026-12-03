// Updates of the day's Discord post after the chores changed: the replacement pass, a hand reassignment or Reshuffle chores
// queues one and the job sends it (job.ts listStep). On a shared-layout day the post is edited and a reply pings members
// newly given a chore; on an old-layout day, or when the post can't be edited, the reply is the whole list. A holder is
// pinged only when no earlier post or reply of the day announced their current chore, so nobody is pinged twice for the
// same chore, and someone moved to a different chore is pinged for it. Kept as chores_events rows (kind list.discord_*),
// like a hand reassignment's reply.
import { installationId, type Database } from "./http.ts";

export const listPending = "list.discord_pending";
export const listSending = "list.discord_sending";

/** A pass's post. `coveredMs`, for a shared-layout day's post: it announced every row made up to then. */
export type ListRun = { readonly pass: string; readonly createdMs: number; readonly discordState: string; readonly coveredMs?: number | null };
export type ListRow = { readonly id: string; readonly choreId: string; readonly slot: number; readonly memberId: string | null; readonly createdMs: number; readonly status: string };
export type ListEvent = { readonly kind: string; readonly detail: string | null; readonly createdMs: number };

/** The day's Discord events that may have mentioned someone, and every updated list: hand-reassignment replies and lists. */
export function mentionEvents(db: Database, date: string) {
  return db.prepare("SELECT kind,detail_json AS detail,created_ms AS createdMs FROM chores_events WHERE installation_id=? AND (kind IN ('reassign.slot.discord_sent','reassign.slot.discord_uncertain') OR kind LIKE 'list.discord_%') AND json_extract(detail_json,'$.date')=?")
    .bind(installationId, date).all<ListEvent>();
}

const parse = (detail: string | null) => { try { return JSON.parse(detail ?? "{}") as { to?: string; chore?: string; slot?: number; sentMs?: number; coveredMs?: number }; } catch { return {}; } };

/**
 * Which of the day's assignment rows a post has already announced, by row ID. A post Discord did not confirm counts as
 * sent, so nobody is pinged twice. The assignment post announced the rows it made (on a shared-layout day, every row it
 * read), the replacement reply the rows it made, a hand reassignment's reply its new holder's row, and an update every row
 * it read (made up to its newest row).
 */
export function announcedRows(runs: readonly ListRun[], rows: readonly ListRow[], events: readonly ListEvent[]): Set<string> {
  const out = new Set<string>();
  const posted = (state: string) => state === "sent" || state === "uncertain";
  for (const run of runs) {
    if (!posted(run.discordState)) continue;
    for (const row of rows) if (row.memberId && (typeof run.coveredMs === "number" ? row.createdMs <= run.coveredMs : row.createdMs === run.createdMs)) out.add(row.id);
  }
  for (const event of events) {
    const detail = parse(event.detail);
    if (event.kind.startsWith("reassign.slot.") && detail.to) {
      for (const row of rows) if (row.memberId === detail.to && row.choreId === detail.chore && row.slot === detail.slot && row.status !== "assigned") out.add(row.id);
    }
    // The rows the list read, by the newest one's time; an older list without it, by when it was claimed.
    const covered = detail.coveredMs ?? detail.sentMs;
    if ((event.kind === "list.discord_sent" || event.kind === "list.discord_uncertain") && typeof covered === "number") {
      for (const row of rows) if (row.memberId && row.createdMs <= covered) out.add(row.id);
    }
  }
  return out;
}

/** The latest update of the day, for the Discord line on Today's chores. */
export function latestList(events: readonly ListEvent[]): { state: "pending" | "sent" | "uncertain" | "failed" | "skipped"; atMs: number } | null {
  const lists = events.filter((event) => event.kind.startsWith("list.discord_")).sort((a, b) => b.createdMs - a.createdMs);
  const last = lists[0];
  if (!last) return null;
  const suffix = last.kind.slice("list.discord_".length);
  const state = suffix === "sending" ? "pending" : suffix as "pending" | "sent" | "uncertain" | "failed" | "skipped";
  return { state, atMs: state === "sent" ? parse(last.detail).sentMs ?? last.createdMs : last.createdMs };
}
