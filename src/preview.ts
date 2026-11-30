// POST /admin/chores/preview, Admin only: what the assignment pass would pick right now for today's first required meeting,
// or the next one within a week, as if every expected member were checked in. It uses the pass's own planner with a fresh
// seed, so each call is a new draw ("Pick again"), and it writes nothing: no run, crew or assignment rows, no Notion, no
// Discord, no audit entry.
import { listLabels, meetingsOnLocalDate, type D1Database } from "@lancerlogin/module-sdk/api";
import { requireAdmin, type AdminRouteContext } from "./connection.ts";
import { installationId, json, refuse, type Database } from "./http.ts";
import { loadDay, planDay } from "./run.ts";
import { localDate, timeZone } from "./time.ts";

/** How far ahead Preview chores looks for a required meeting, today included. */
export const previewDays = 7;

export type PreviewSlot = { readonly memberId: string | null; readonly name: string | null; readonly teams: readonly string[] };
export type PreviewChore = { readonly choreId: string; readonly name: string; readonly area: string | null; readonly url: string | null; readonly peopleNeeded: number; readonly slots: readonly PreviewSlot[] };
export type Preview = {
  readonly meeting: { readonly date: string; readonly title: string; readonly startsAt: string } | null;
  /** Why there is nothing to pick: no required meeting within a week, the Chores database not read from Notion yet, or no
   * active chore runs that day. */
  readonly empty: "no_meeting" | "catalog_unread" | "catalog_error" | "no_chores" | null;
  readonly timeZone: string;
  readonly pairTeams: boolean;
  /** Members expected at the meeting who are on the active roster, before the "never" labels are applied. */
  readonly expected: number;
  readonly chores: readonly PreviewChore[];
  /** Expected members left out by a "never" label, with the labels that left them out. */
  readonly excluded: readonly { readonly name: string; readonly labels: readonly string[] }[];
  /** Eligible members who got no chore because every place was filled. */
  readonly unpicked: readonly string[];
};

const addDays = (date: string, days: number) => { const at = new Date(`${date}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10); };
const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/** Today if it has a required meeting (even one already started), else the next day within a week that does. */
async function meetingDay(db: Database, today: string) {
  for (let add = 0; add < previewDays; add++) {
    const date = addDays(today, add);
    const meetings = await meetingsOnLocalDate(db as unknown as D1Database, installationId, date, { requiredOnly: true });
    if (!meetings) return undefined;
    const first = [...meetings].sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt))[0];
    if (first) return { date, title: first.title, startsAt: first.startsAt };
  }
  return null;
}

export async function preview(db: Database, now: number): Promise<Preview | Response> {
  const zone = await timeZone(db);
  const meeting = await meetingDay(db, localDate(now, zone));
  if (meeting === undefined) return refuse(409, "attendance_unavailable", "Attendance is unavailable, so Chores can't see the meetings. Try again in a minute.");
  const none = { timeZone: zone, expected: 0, chores: [], excluded: [], unpicked: [] };
  if (!meeting) return { ...none, meeting: null, empty: "no_meeting", pairTeams: true };
  const [day, labels] = await Promise.all([loadDay(db, now, meeting.date), listLabels(db as unknown as D1Database, installationId)]);
  if (!day.meetings) return refuse(409, "attendance_unavailable", "Attendance is unavailable, so Chores can't see the meetings. Try again in a minute.");
  const pairTeams = day.settings.pairTeams;
  const expected = [...day.expected].filter((id) => day.roster.has(id));
  if (!day.chores.length) {
    // The job reads the Chores database every few minutes, also while Chores is off; until its first read finishes there's nothing to go on.
    const sync = await db.prepare("SELECT finished_ms AS finishedMs,last_error AS lastError FROM chores_sync WHERE installation_id=? AND stream='catalog'").bind(installationId).first<{ finishedMs: number | null; lastError: string | null }>();
    const empty = sync?.lastError ? "catalog_error" : sync?.finishedMs ? "no_chores" : "catalog_unread";
    return { ...none, meeting, empty, pairTeams, expected: expected.length };
  }

  const { plan } = await planDay(db, day, crypto.randomUUID());
  const labelName = new Map(labels.map((label) => [label.id, label.name]));
  const teamsOf = new Map(day.eligible.map((member) => [member.memberId, member.teamLabelIds.map((id) => labelName.get(id) ?? "").filter(Boolean)]));
  const chores = day.chores.map((chore) => ({
    choreId: chore.id, name: chore.name, area: chore.area, url: chore.url, peopleNeeded: Math.max(1, chore.peopleNeeded),
    slots: plan.slots.filter((slot) => slot.choreId === chore.id).sort((a, b) => a.slot - b.slot)
      .map((slot) => ({ memberId: slot.memberId, name: slot.memberName, teams: slot.memberId ? teamsOf.get(slot.memberId) ?? [] : [] })),
  }));
  const picked = new Set(plan.slots.flatMap((slot) => slot.memberId ? [slot.memberId] : []));
  const eligible = new Set(day.eligible.map((member) => member.memberId));
  const never = new Set(day.settings.excludedLabelIds);
  const excluded = expected.filter((id) => !eligible.has(id)).map((id) => day.roster.get(id)!)
    .map((member) => ({ name: member.name, labels: member.labelIds.filter((id) => never.has(id)).map((id) => labelName.get(id) ?? "").filter(Boolean) }))
    .sort((a, b) => byName(a.name, b.name));
  const unpicked = day.eligible.filter((member) => !picked.has(member.memberId)).map((member) => member.name).sort(byName);
  return { meeting, empty: null, timeZone: zone, pairTeams, expected: expected.length, chores, excluded, unpicked };
}

/** /admin/chores/preview */
export async function previewRoute(context: AdminRouteContext): Promise<Response> {
  if (context.request.method !== "POST") return refuse(405, "method_not_allowed", "Use POST.");
  await requireAdmin(context);
  const result = await preview(context.db as Database, Date.now());
  return result instanceof Response ? result : json(result);
}
