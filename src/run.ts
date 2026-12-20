// The database side of picking: load one local day, run the assignment pass, the replacement pass and a single-slot
// reassignment, and save the result. Planning is local (no Notion, no Discord), so it fits one request or job slice; the
// job delivers to Notion and Discord afterwards. Every pass is one D1 batch that starts with a plain INSERT of its run
// row, so a second run of the same pass fails that INSERT and the whole batch rolls back: a pass happens at most once.
//
// Chore log layout (1.7.0): a day planned from now on has one Chore log row per chore (chores_log_rows), with every holder in
// Person, and its assignment rows have no Notion page of their own. Each change of a chore's holders bumps its row's
// people_rev, which the job writes to Notion, and queues an update of the day's Discord post. A day planned before keeps
// the one-row-per-person layout (log_layout 'person') until it ends.
import { expectedMembersForDay, listActiveRosterWithLabels, meetingsOnLocalDate, presentMembersForDay, type D1Database } from "@lancerlogin/module-sdk/api";
import { readSettings, seasonStart, type Settings } from "./admin.ts";
import { event, installationId, type Database, type Statement } from "./http.ts";
import { assignedDays, type LedgerRow } from "./ledger.ts";
import { planAssignment, planReplacement, planReshuffle, replacementOptions, type Candidate, type LiveHolding, type Slot } from "./pick.ts";
import { localDate, timeZone } from "./time.ts";

export type Meeting = { readonly id: string; readonly title: string; readonly startsAt: string; readonly endsAt: string };
export type RosterMember = { readonly id: string; readonly name: string; readonly discordUserId: string | null; readonly labelIds: readonly string[] };
export type CatalogChore = { readonly id: string; readonly name: string; readonly area: string | null; readonly peopleNeeded: number; readonly url: string | null };

export type Day = {
  readonly date: string; readonly zone: string; readonly settings: Settings;
  /** undefined while Attendance is unavailable. */
  readonly meetings: readonly Meeting[] | undefined;
  readonly roster: ReadonlyMap<string, RosterMember>;
  readonly expected: ReadonlySet<string>;
  /** Checked in at one of the day's required meetings and not checked out. */
  readonly present: ReadonlySet<string>;
  /** False when Attendance answered no presence at all: then nobody may be treated as absent. */
  readonly presenceKnown: boolean;
  readonly eligible: readonly Candidate[];
  readonly chores: readonly CatalogChore[];
  readonly seasonStart: string | null;
};

const name = (member: { firstName: string; lastName: string }) => `${member.firstName} ${member.lastName}`.trim();

/** Weekday of a local date, 0 for Sunday. */
export const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The crew period a date belongs to: that week's Monday in week mode, the date itself in day mode. */
export function periodKey(date: string, period: "week" | "day"): string {
  if (period === "day") return date;
  const at = new Date(`${date}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
  return at.toISOString().slice(0, 10);
}

/** Active catalogue chores that run on a date: Days blank (mask 0) or including its weekday. */
export async function choresFor(db: Database, date: string): Promise<CatalogChore[]> {
  const rows = await db.prepare("SELECT page_id AS id,name,area,people_needed AS peopleNeeded,page_url AS url FROM chores_catalog WHERE installation_id=? AND active=1 AND (days_mask=0 OR (days_mask >> ?) & 1 = 1) ORDER BY name COLLATE NOCASE,page_id")
    .bind(installationId, weekday(date)).all<CatalogChore>();
  return rows.results ?? [];
}

/** Everything picking needs about one local day, read in parallel. */
export async function loadDay(db: Database, now: number, date?: string): Promise<Day> {
  const zone = await timeZone(db);
  const day = date ?? localDate(now, zone);
  const core = db as unknown as D1Database;
  const [settings, meetings, present, expected, roster, chores, starts] = await Promise.all([
    readSettings(db, now),
    meetingsOnLocalDate(core, installationId, day, { requiredOnly: true }),
    presentMembersForDay(core, installationId, day, { requiredOnly: true }),
    expectedMembersForDay(core, installationId, day, { requiredOnly: true }),
    listActiveRosterWithLabels(core, installationId, day),
    choresFor(db, day),
    seasonStart(db),
  ]);
  const members = new Map<string, RosterMember>(roster.map((member) => [member.id, { id: member.id, name: name(member), discordUserId: member.discordUserId ?? null, labelIds: member.labels.map((label) => label.id) }]));
  const expectedIds = new Set((expected ?? []).filter((row) => row.expected).map((row) => row.memberId));
  const excluded = new Set(settings.excludedLabelIds); const teams = new Set(settings.pairTeams ? settings.teamLabelIds : []);
  const eligible = [...members.values()].filter((member) => expectedIds.has(member.id) && !member.labelIds.some((id) => excluded.has(id)))
    .map((member) => ({ memberId: member.id, name: member.name, teamLabelIds: member.labelIds.filter((id) => teams.has(id)) }));
  // A member counts as present while their latest required-meeting check-in has not been followed by a check-out.
  const presentIds = new Set((present ?? []).filter((row) => !row.checkedOut).map((row) => row.memberId));
  return {
    date: day, zone, settings, meetings: meetings?.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt })),
    roster: members, expected: expectedIds, present: presentIds, presenceKnown: present !== undefined, eligible, chores, seasonStart: starts,
  };
}

/** Days each member was assigned a chore since the season start, before `date`. */
export async function daysAssigned(db: Database, day: Pick<Day, "date" | "seasonStart">): Promise<Map<string, number>> {
  const rows = await db.prepare("SELECT member_id AS memberId,run_date AS runDate,dry_run AS dryRun,status,done FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND member_id IS NOT NULL AND run_date>=? AND run_date<?")
    .bind(installationId, day.seasonStart ?? "0000-00-00", day.date).all<{ memberId: string; runDate: string; dryRun: number; status: LedgerRow["status"]; done: number }>();
  return assignedDays((rows.results ?? []).map((row) => ({ ...row, dryRun: row.dryRun === 1, done: row.done === 1 })), day.seasonStart, day.date);
}

export type PassResult = { readonly ok: true } | { readonly ok: false; readonly code: "already_run" | "not_assigned" | "attendance_unavailable" | "no_meeting" | "no_chores" | "done_stale" };

/**
 * A shared-layout day's Done state: the chores whose Chore log row is ticked Done (ticked per row, so an unfilled place on
 * a ticked chore is ticked too), and whether the Done copy is fresh enough to change anyone's chore. Nobody on a ticked row
 * is replaced, reassigned or reshuffled, and nobody is added to it.
 */
export async function doneState(db: Database, date: string, now: number): Promise<{ ticked: ReadonlySet<string>; fresh: boolean }> {
  const [rows, sync] = await Promise.all([
    db.prepare("SELECT chore_page_id AS choreId,done,notion_page_id AS pageId FROM chores_log_rows WHERE installation_id=? AND run_date=?").bind(installationId, date).all<{ choreId: string; done: number; pageId: string | null }>(),
    db.prepare("SELECT finished_ms AS finishedMs FROM chores_sync WHERE installation_id=? AND stream='done'").bind(installationId).first<{ finishedMs: number | null }>(),
  ]);
  const logs = rows.results ?? [];
  return { ticked: new Set(logs.filter((row) => row.done === 1).map((row) => row.choreId)), fresh: !logs.some((row) => row.pageId) || (sync?.finishedMs ?? 0) >= now - reshuffleDoneMs };
}

const runExists = async (db: Database, date: string, pass: "assign" | "reassign", dryRun: boolean) =>
  Boolean(await db.prepare("SELECT 1 AS present FROM chores_runs WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=?").bind(installationId, date, pass, dryRun ? 1 : 0).first());

const insertRun = (db: Database, values: { date: string; pass: "assign" | "reassign"; dryRun: boolean; status: string; skipReason?: string; trigger: string; actor: string | null; seed: string | null; presence?: string[]; shortfall?: number; discord: "none" | "pending"; now: number }) =>
  db.prepare("INSERT INTO chores_runs(installation_id,run_date,pass,dry_run,status,skip_reason,trigger,actor_user_id,rng_seed,presence_json,shortfall,discord_state,discord_nonce,log_layout,created_ms,updated_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'chore',?,?)")
    .bind(installationId, values.date, values.pass, values.dryRun ? 1 : 0, values.status, values.skipReason ?? null, values.trigger, values.actor, values.seed, values.presence ? JSON.stringify(values.presence) : null, values.shortfall ?? 0, values.discord, values.discord === "pending" ? crypto.randomUUID().replaceAll("-", "").slice(0, 25) : null, values.now, values.now);

/** A day in the shared Chore log layout (one row per chore): its assignment run was planned by 1.7.0 or later. */
export async function sharedDay(db: Database, date: string, dryRun = false): Promise<boolean> {
  const run = await db.prepare("SELECT log_layout AS layout FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=?").bind(installationId, date, dryRun ? 1 : 0).first<{ layout: string }>();
  return run?.layout === "chore";
}

/** An assignment row's Notion state: on a shared-layout day the chore's Chore log row carries the holder, not a row of its own. */
const holderState = (dryRun: boolean, shared: boolean) => dryRun || shared ? "skipped" : "pending";

const insertAssignment = (db: Database, values: { date: string; dryRun: boolean; shared: boolean; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: "assigned" | "replacement" | "unfilled"; now: number }) =>
  db.prepare("INSERT INTO chores_assignments(installation_id,id,run_date,dry_run,chore_page_id,chore_name,slot,member_id,member_name,status,notion_state,created_ms,updated_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(installationId, crypto.randomUUID(), values.date, values.dryRun ? 1 : 0, values.choreId, values.choreName, values.slot, values.memberId, values.memberName, values.status,
      values.status === "unfilled" ? "skipped" : holderState(values.dryRun, values.shared), values.now, values.now);

/**
 * The chore's holders changed on a shared-layout day: its Chore log row needs Person written again (people_rev moves on),
 * and a chore that has a holder but no row yet gets one. A chore nobody holds gets no new row; one that has a row keeps it,
 * and its Person is emptied. Placed after the batch's changes, so the holder check sees them.
 */
export function touchLogRow(db: Database, values: { date: string; choreId: string; choreName: string; now: number }): Statement[] {
  return [
    db.prepare("UPDATE chores_log_rows SET people_rev=people_rev+1,notion_state=CASE WHEN notion_state='skipped' THEN 'pending' ELSE notion_state END,updated_ms=? WHERE installation_id=? AND run_date=? AND chore_page_id=?")
      .bind(values.now, installationId, values.date, values.choreId),
    db.prepare(`INSERT OR IGNORE INTO chores_log_rows(installation_id,run_date,chore_page_id,chore_name,notion_state,people_rev,created_ms,updated_ms) SELECT ?,?,?,?,'pending',1,?,?
      WHERE EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND chore_page_id=? AND status IN ('assigned','replacement') AND member_id IS NOT NULL)`)
      .bind(installationId, values.date, values.choreId, values.choreName.slice(0, 200), values.now, values.now, installationId, values.date, values.choreId),
  ];
}

/**
 * Keep the day's Discord post current after a change on a shared-layout day: one update waits in chores_events (kind
 * list.discord_pending) and the job edits the post, then replies pinging members newly given a chore. Queued only while
 * the post is out or still going out, and only one at a time: a waiting update reads the rows when it runs. `guard` is an
 * extra condition, such as the change having happened.
 */
export function queueUpdate(db: Database, values: { date: string; actor: string | null; now: number; guard?: { sql: string; bindings: unknown[] } }): Statement {
  return db.prepare(`INSERT INTO chores_events(installation_id,id,kind,actor_user_id,run_date,detail_json,created_ms) SELECT ?,?,'list.discord_pending',?,?,?,?
    WHERE EXISTS (SELECT 1 FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND discord_state IN ('pending','uncertain','sent'))
    AND NOT EXISTS (SELECT 1 FROM chores_events WHERE installation_id=? AND kind='list.discord_pending' AND run_date=?)${values.guard ? ` AND ${values.guard.sql}` : ""}`)
    .bind(installationId, crypto.randomUUID(), values.actor, values.date, JSON.stringify({ date: values.date }), values.now, installationId, values.date, installationId, values.date, ...(values.guard?.bindings ?? []));
}

/**
 * Whether assignment row `a` gets the Done of its chore's shared Chore log row `l` (N36): its member was on the row as Notion
 * last showed it (synced_members_json), since that is the row that was ticked. Chores never writes Person on a ticked row, so
 * a member given the chore after the tick, before Done reached Chores, gets none of it, and the member taken off it keeps it.
 * Without that record (a row written before 1.7.1, or adopted from an unclear create), the chore's holders now.
 */
export const creditedSql = (a: string, l: string) =>
  `${a}.member_id IS NOT NULL AND CASE WHEN ${l}.synced_members_json IS NULL THEN ${a}.status IN ('assigned','replacement') ELSE ${a}.status IN ('assigned','replacement','reassigned') AND ${a}.member_id IN (SELECT value FROM json_each(${l}.synced_members_json)) END`;

/** One touchLogRow per chore that changed. */
const touchChores = (db: Database, date: string, rows: readonly { choreId: string; choreName: string }[], now: number): Statement[] =>
  [...new Map(rows.map((row) => [row.choreId, row])).values()].flatMap((row) => touchLogRow(db, { date, choreId: row.choreId, choreName: row.choreName, now }));

/** Whether the run should post to Discord: live, with a channel chosen. */
const posts = (settings: Settings) => !settings.dryRun && Boolean(settings.discordChannelId);

/** Record a skipped scheduled pass so the job stops checking it today. */
export async function skipPass(db: Database, date: string, pass: "assign" | "reassign", dryRun: boolean, reason: string, now: number): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO chores_runs(installation_id,run_date,pass,dry_run,status,skip_reason,trigger,created_ms,updated_ms) VALUES (?,?,?,?,'skipped',?,'schedule',?,?)")
    .bind(installationId, date, pass, dryRun ? 1 : 0, reason, now, now).run();
}

/**
 * What the assignment pass picks for `day` with `seed`: the slots of the day's chores, this period's crew and fair picking
 * from `day.eligible`. Reads only, so Preview chores uses it too.
 */
export async function planDay(db: Database, day: Day, seed: string, dryRun = false) {
  const slots: Slot[] = day.chores.flatMap((chore) => Array.from({ length: Math.max(1, chore.peopleNeeded) }, (_, slot) => ({ choreId: chore.id, choreName: chore.name, slot })));
  const key = periodKey(day.date, day.settings.period);
  const [crew, days] = await Promise.all([
    db.prepare("SELECT chore_page_id AS choreId,slot,member_id AS memberId,member_name AS memberName FROM chores_crew WHERE installation_id=? AND period_key=? AND dry_run=?").bind(installationId, key, dryRun ? 1 : 0).all<{ choreId: string; slot: number; memberId: string | null; memberName: string }>(),
    daysAssigned(db, day),
  ]);
  return { key, plan: planAssignment({ slots, eligible: day.eligible, assignedDays: days, crew: crew.results ?? [], seed }) };
}

/** The assignment pass for `day`. */
export async function assignPass(db: Database, day: Day, trigger: "schedule" | "manual", actor: string | null, now: number): Promise<PassResult> {
  const dryRun = day.settings.dryRun;
  if (await runExists(db, day.date, "assign", dryRun)) return { ok: false, code: "already_run" };
  if (!day.meetings) return { ok: false, code: "attendance_unavailable" };
  if (!day.meetings.length) return { ok: false, code: "no_meeting" };
  if (!day.chores.length) return { ok: false, code: "no_chores" };
  const seed = crypto.randomUUID();
  const { key, plan } = await planDay(db, day, seed, dryRun);
  const statements: Statement[] = [
    insertRun(db, { date: day.date, pass: "assign", dryRun, status: dryRun ? "done" : "planned", trigger, actor, seed, shortfall: plan.slots.filter((slot) => slot.status === "unfilled").length, discord: posts(day.settings) ? "pending" : "none", now }),
    ...plan.newCrew.map((holder) => db.prepare("INSERT OR IGNORE INTO chores_crew(installation_id,period_key,dry_run,chore_page_id,slot,member_id,member_name,created_ms) VALUES (?,?,?,?,?,?,?,?)")
      .bind(installationId, key, dryRun ? 1 : 0, holder.choreId, holder.slot, holder.memberId, holder.memberName, now)),
    ...plan.slots.map((slot) => insertAssignment(db, { date: day.date, dryRun, shared: true, ...slot, now })),
    // One Chore log row per chore somebody was picked for. A chore nobody was picked for gets none.
    ...(dryRun ? [] : touchChores(db, day.date, plan.slots.filter((slot) => slot.memberId), now)),
    event(db, "pass.assign", now, { actor: actor ?? undefined, detail: { date: day.date, dryRun, trigger, slots: plan.slots.length } }),
  ];
  try { await db.batch(statements); }
  catch (error) { if (await runExists(db, day.date, "assign", dryRun)) return { ok: false, code: "already_run" }; throw error; }
  return { ok: true };
}

type HoldingRow = { id: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: LiveHolding["status"]; notionPageId: string | null; done: number };

/** Today's live holdings: one per slot. */
export async function liveHoldings(db: Database, date: string, dryRun: boolean): Promise<HoldingRow[]> {
  const rows = await db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,notion_page_id AS notionPageId,done FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=? AND status IN ('assigned','replacement','unfilled') ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot")
    .bind(installationId, date, dryRun ? 1 : 0).all<HoldingRow>();
  return rows.results ?? [];
}

const holdings = (rows: readonly HoldingRow[]): LiveHolding[] => rows.map((row) => ({ assignmentId: row.id, choreId: row.choreId, choreName: row.choreName, slot: row.slot, memberId: row.memberId, memberName: row.memberName, status: row.status }));

/**
 * Take a holder off a slot. With a Chore log row it is marked for a Status update ("Reassigned (not checked in)"); without
 * one nothing is sent to Notion. An unfilled row has no Notion row and is simply removed.
 */
const retire = (db: Database, row: HoldingRow, now: number, taker?: Taker): Statement => {
  const guard = taker ? ` AND ${memberFree}` : "";
  const values = taker ? [installationId, taker.date, taker.dryRun ? 1 : 0, taker.memberId] : [];
  return row.status === "unfilled"
    ? db.prepare(`DELETE FROM chores_assignments WHERE installation_id=? AND id=? AND status='unfilled'${guard}`).bind(installationId, row.id, ...values)
    // A create still in flight (uncertain) stays uncertain: the job's read of the day's log finds its row and then queues the
    // Status update, so the replacement never adopts it.
    : db.prepare(`UPDATE chores_assignments SET status='reassigned',notion_state=CASE WHEN notion_page_id IS NOT NULL THEN 'pending' WHEN notion_state='uncertain' THEN 'uncertain' ELSE 'skipped' END,updated_ms=? WHERE installation_id=? AND id=? AND status=?${guard}`)
      .bind(now, installationId, row.id, row.status, ...values);
};

/** The member taking a slot. Their having no live chore today is checked inside the batch, so two moves at once can't give one member two chores. */
type Taker = { readonly memberId: string; readonly date: string; readonly dryRun: boolean };
const memberFree = "NOT EXISTS (SELECT 1 FROM chores_assignments h WHERE h.installation_id=? AND h.run_date=? AND h.dry_run=? AND h.member_id=? AND h.status IN ('assigned','replacement'))";

/** A replacement row, inserted only while its member holds no live chore today and its slot is free. */
const insertTaker = (db: Database, id: string, values: { date: string; dryRun: boolean; shared: boolean; choreId: string; choreName: string; slot: number; memberId: string; memberName: string; now: number; status?: "replacement" | "assigned" }) =>
  db.prepare(`INSERT INTO chores_assignments(installation_id,id,run_date,dry_run,chore_page_id,chore_name,slot,member_id,member_name,status,notion_state,created_ms,updated_ms)
    SELECT ?,?,?,?,?,?,?,?,?,'${values.status ?? "replacement"}',?,?,? WHERE ${memberFree} AND NOT EXISTS (SELECT 1 FROM chores_assignments s WHERE s.installation_id=? AND s.run_date=? AND s.dry_run=? AND s.chore_page_id=? AND s.slot=? AND s.status IN ('assigned','replacement','unfilled'))`)
    .bind(installationId, id, values.date, values.dryRun ? 1 : 0, values.choreId, values.choreName, values.slot, values.memberId, values.memberName, holderState(values.dryRun, values.shared), values.now, values.now,
      installationId, values.date, values.dryRun ? 1 : 0, values.memberId,
      installationId, values.date, values.dryRun ? 1 : 0, values.choreId, values.slot);

/** Take a holder off its slot only when the planned taker already holds a live chore today (the race the guards above lose). */
const retireIfTaken = (db: Database, row: HoldingRow, now: number, taker: Taker): Statement =>
  db.prepare(`UPDATE chores_assignments SET status='reassigned',notion_state=CASE WHEN notion_page_id IS NOT NULL THEN 'pending' WHEN notion_state='uncertain' THEN 'uncertain' ELSE 'skipped' END,updated_ms=? WHERE installation_id=? AND id=? AND status=? AND NOT ${memberFree}`)
    .bind(now, installationId, row.id, row.status, installationId, taker.date, taker.dryRun ? 1 : 0, taker.memberId);

/** An unfilled row for a slot that has no live row left. */
const insertUnfilledIfFree = (db: Database, values: { date: string; dryRun: boolean; choreId: string; choreName: string; slot: number; now: number }) =>
  db.prepare(`INSERT INTO chores_assignments(installation_id,id,run_date,dry_run,chore_page_id,chore_name,slot,member_id,member_name,status,notion_state,created_ms,updated_ms)
    SELECT ?,?,?,?,?,?,?,NULL,NULL,'unfilled','skipped',?,? WHERE NOT EXISTS (SELECT 1 FROM chores_assignments s WHERE s.installation_id=? AND s.run_date=? AND s.dry_run=? AND s.chore_page_id=? AND s.slot=? AND s.status IN ('assigned','replacement','unfilled'))`)
    .bind(installationId, crypto.randomUUID(), values.date, values.dryRun ? 1 : 0, values.choreId, values.choreName, values.slot, values.now, values.now,
      installationId, values.date, values.dryRun ? 1 : 0, values.choreId, values.slot);

/** The replacement pass for `day`: holders not checked in now are replaced from members who are. */
export async function replacementPass(db: Database, day: Day, trigger: "schedule" | "manual", actor: string | null, now: number): Promise<PassResult> {
  const dryRun = day.settings.dryRun;
  if (!await runExists(db, day.date, "assign", dryRun)) return { ok: false, code: "not_assigned" };
  if (await runExists(db, day.date, "reassign", dryRun)) return { ok: false, code: "already_run" };
  if (!day.meetings || !day.presenceKnown) return { ok: false, code: "attendance_unavailable" };
  const [rows, days, shared, state] = await Promise.all([liveHoldings(db, day.date, dryRun), daysAssigned(db, day), sharedDay(db, day.date, dryRun), doneState(db, day.date, now)]);
  // A stale Done copy waits: a chore just ticked Done must not have its people changed. The job tries again later.
  if (shared && !state.fresh) return { ok: false, code: "done_stale" };
  const seed = crypto.randomUUID();
  // A chore ticked Done keeps everyone on its row, checked in or not.
  const present = shared ? new Set([...day.present, ...rows.filter((row) => state.ticked.has(row.choreId) && row.memberId).map((row) => row.memberId!)]) : day.present;
  const plan = planReplacement({ holdings: holdings(rows), present, eligible: day.eligible, assignedDays: days, seed });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const statements: Statement[] = [];
  let changed = 0, shortfall = 0;
  const touched: HoldingRow[] = [];
  for (const item of plan) {
    const row = byId.get(item.assignmentId)!;
    if (item.outcome === "kept" || row.status === "unfilled" || row.memberId === null) continue;
    changed++; touched.push(row);
    if (item.replacement) {
      const taker = { memberId: item.replacement.memberId, date: day.date, dryRun };
      statements.push(
        retire(db, row, now, taker),
        insertTaker(db, crypto.randomUUID(), { date: day.date, dryRun, shared, choreId: row.choreId, choreName: row.choreName, slot: row.slot, memberId: item.replacement.memberId, memberName: item.replacement.name, now }),
        // If someone hand-assigned the replacement a chore meanwhile, the two statements above did nothing: the absent holder
        // still comes off and the slot is left unfilled, as when nobody is free. Neither runs once the holder was retired above.
        retireIfTaken(db, row, now, taker),
        insertUnfilledIfFree(db, { date: day.date, dryRun, choreId: row.choreId, choreName: row.choreName, slot: row.slot, now }),
      );
    } else { shortfall++; statements.push(retire(db, row, now), insertAssignment(db, { date: day.date, dryRun, shared, choreId: row.choreId, choreName: row.choreName, slot: row.slot, memberId: null, memberName: null, status: "unfilled", now })); }
  }
  // Shared layout: the changed chores' rows get their new Person, and the post is edited with a ping reply, not a reply
  // naming who replaced whom.
  if (shared && changed && !dryRun) {
    statements.push(...touchChores(db, day.date, touched, now));
    if (posts(day.settings)) statements.push(queueUpdate(db, { date: day.date, actor, now }));
  }
  // The planned shortfall misses a slot left unfilled by the fallback above: count what this pass actually left unfilled.
  if (changed) statements.push(db.prepare("UPDATE chores_runs SET shortfall=(SELECT COUNT(*) FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=? AND status='unfilled' AND created_ms=?) WHERE installation_id=? AND run_date=? AND pass='reassign' AND dry_run=?")
    .bind(installationId, day.date, dryRun ? 1 : 0, now, installationId, day.date, dryRun ? 1 : 0));
  statements.unshift(insertRun(db, { date: day.date, pass: "reassign", dryRun, status: dryRun ? "done" : "planned", trigger, actor, seed, presence: [...day.present].sort(), shortfall, discord: changed && !shared && posts(day.settings) ? "pending" : "none", now }));
  statements.push(event(db, "pass.reassign", now, { actor: actor ?? undefined, detail: { date: day.date, dryRun, trigger, changed, shortfall } }));
  try { await db.batch(statements); }
  catch (error) { if (await runExists(db, day.date, "reassign", dryRun)) return { ok: false, code: "already_run" }; throw error; }
  return { ok: true };
}

export type ReshuffleResult = { readonly ok: true; readonly changed: number; readonly unfilled: number; readonly kept: number }
  | { readonly ok: false; readonly code: "not_assigned" | "attendance_unavailable" | "nothing_to_reshuffle" | "done_stale" | "stale" };

/** Reshuffle refuses while the Done copy is older than this, so a chore just ticked Done isn't handed to someone else. */
export const reshuffleDoneMs = 15 * 60_000;

/**
 * Reshuffle chores: every chore not Done today starts fresh with a member checked in now, preferring members without a
 * chore (see planReshuffle). Everything Chores holds for those slots today goes: the holders and any earlier Reassigned
 * rows. A row with a Chore log page is marked retired_by='reshuffle' until the job has moved the page to Notion's trash,
 * then deleted; one without is deleted at once. New holders are plain Assigned rows the job writes, including a holder
 * who drew their own slot again from a Replacement row. With a channel and the day's post sent, an updated list is
 * queued for Discord, which pings everyone whose chore changed. One D1 batch: every holder comes off before anyone is put
 * on, and a slot changed by someone else meanwhile is left as they made it. Today only: a week crew is not changed.
 */
export async function reshufflePass(db: Database, day: Day, actor: string, now: number): Promise<ReshuffleResult> {
  const dryRun = day.settings.dryRun;
  if (!await runExists(db, day.date, "assign", dryRun)) return { ok: false, code: "not_assigned" };
  if (!day.meetings || !day.presenceKnown) return { ok: false, code: "attendance_unavailable" };
  const [rows, days, doneSync, shared, logged, state] = await Promise.all([
    liveHoldings(db, day.date, dryRun), daysAssigned(db, day),
    db.prepare("SELECT finished_ms AS finishedMs FROM chores_sync WHERE installation_id=? AND stream='done'").bind(installationId).first<{ finishedMs: number | null }>(),
    sharedDay(db, day.date, dryRun),
    db.prepare("SELECT 1 AS present FROM chores_log_rows WHERE installation_id=? AND run_date=? AND notion_page_id IS NOT NULL LIMIT 1").bind(installationId, day.date).first(),
    doneState(db, day.date, now),
  ]);
  // Every Done row stays, with or without a member (one removed from the roster keeps the slot; it can't be moved). On a
  // shared-layout day, every place on a chore whose row is ticked stays, an unfilled one included.
  const kept = new Set(rows.filter((row) => row.done === 1 || shared && state.ticked.has(row.choreId)).map((row) => row.id));
  if (rows.length === kept.size) return { ok: false, code: "nothing_to_reshuffle" };
  if ((logged || rows.some((row) => row.notionPageId)) && (doneSync?.finishedMs ?? 0) < now - reshuffleDoneMs) return { ok: false, code: "done_stale" };
  const plan = planReshuffle({ holdings: holdings(rows), present: day.present, eligible: day.eligible, assignedDays: days, seed: crypto.randomUUID(), kept });
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Who takes each slot that changes. A slot whose holder drew it again stays, unless it was a Replacement row: that one
  // is made again as Assigned. An unfilled slot nobody is left for stays as it is.
  const moving = plan.flatMap((item) => {
    const row = byId.get(item.assignmentId)!;
    if (kept.has(row.id)) return [];
    if (item.outcome === "kept") return row.status === "replacement" && row.memberId ? [{ row, taker: { memberId: row.memberId, name: row.memberName ?? "" } }] : [];
    if (!item.replacement && row.status === "unfilled") return [];
    return [{ row, taker: item.replacement }];
  });
  // Every slot not Done starts fresh: its earlier Reassigned rows go, whether or not its holder changes.
  const fresh = rows.filter((row) => !kept.has(row.id));
  const history: Statement[] = fresh.flatMap((row) => [
    db.prepare("DELETE FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=? AND chore_page_id=? AND slot=? AND status='reassigned' AND retired_by IS NULL AND done=0 AND notion_page_id IS NULL AND notion_state<>'uncertain'")
      .bind(installationId, day.date, dryRun ? 1 : 0, row.choreId, row.slot),
    db.prepare("UPDATE chores_assignments SET retired_by='reshuffle',notion_state=CASE WHEN notion_page_id IS NOT NULL THEN 'pending' ELSE notion_state END,updated_ms=? WHERE installation_id=? AND run_date=? AND dry_run=? AND chore_page_id=? AND slot=? AND status='reassigned' AND retired_by IS NULL AND done=0")
      .bind(now, installationId, day.date, dryRun ? 1 : 0, row.choreId, row.slot),
  ]);
  const off: Statement[] = moving.flatMap(({ row }) => row.status === "unfilled"
    ? [db.prepare("DELETE FROM chores_assignments WHERE installation_id=? AND id=? AND status='unfilled'").bind(installationId, row.id)]
    : [
      // No Chore log page and no create in flight: nothing to trash, so the row just goes.
      db.prepare("DELETE FROM chores_assignments WHERE installation_id=? AND id=? AND status=? AND done=0 AND notion_page_id IS NULL AND notion_state<>'uncertain'").bind(installationId, row.id, row.status),
      // As retire(): an unclear create stays uncertain until the day's log is read, then its page is trashed too.
      db.prepare("UPDATE chores_assignments SET status='reassigned',retired_by='reshuffle',notion_state=CASE WHEN notion_page_id IS NOT NULL THEN 'pending' ELSE notion_state END,updated_ms=? WHERE installation_id=? AND id=? AND status=? AND done=0")
        .bind(now, installationId, row.id, row.status),
    ]);
  const on: Statement[] = moving.flatMap(({ row, taker }) => [
    ...(taker ? [insertTaker(db, crypto.randomUUID(), { date: day.date, dryRun, shared, choreId: row.choreId, choreName: row.choreName, slot: row.slot, memberId: taker.memberId, memberName: taker.name, now, status: "assigned" })] : []),
    // Nobody left, or the taker got a chore by hand meanwhile: the slot is unfilled. Does nothing when the slot is held.
    insertUnfilledIfFree(db, { date: day.date, dryRun, choreId: row.choreId, choreName: row.choreName, slot: row.slot, now }),
  ]);
  // Shared layout: each chore that changed keeps its Chore log row, with Person written again.
  const touch = shared && !dryRun ? touchChores(db, day.date, moving.map(({ row }) => row), now) : [];
  const statements = [...history, ...off, ...on, ...touch, event(db, "pass.reshuffle", now, { actor, detail: { date: day.date, planned: moving.length, kept: kept.size } })];
  // The updated list, when the day's post is out or still to go out (the list waits for it), unless one is already waiting:
  // that one reads the rows when it sends. A list being sent right now doesn't count, so these changes get their own.
  if (posts(day.settings)) statements.push(db.prepare(`INSERT INTO chores_events(installation_id,id,kind,actor_user_id,run_date,detail_json,created_ms) SELECT ?,?,'list.discord_pending',?,?,?,? WHERE EXISTS (SELECT 1 FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND discord_state IN ('pending','uncertain','sent'))
    AND EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND created_ms=? AND status IN ('assigned','unfilled'))
    AND NOT EXISTS (SELECT 1 FROM chores_events WHERE installation_id=? AND kind='list.discord_pending' AND run_date=?)`)
    .bind(installationId, crypto.randomUUID(), actor, day.date, JSON.stringify({ date: day.date }), now, installationId, day.date, installationId, day.date, now, installationId, day.date));
  if (!moving.length && !history.length) return { ok: true, changed: 0, unfilled: 0, kept: kept.size };
  try { await db.batch(statements); }
  catch { return { ok: false, code: "stale" }; }
  // What the batch did, not what was planned: a slot can fall back to unfilled when someone else got there first.
  const made = await db.prepare("SELECT SUM(status='assigned') AS filled,SUM(status='unfilled') AS unfilled FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=? AND created_ms=?")
    .bind(installationId, day.date, dryRun ? 1 : 0, now).first<{ filled: number | null; unfilled: number | null }>();
  return { ok: true, changed: made?.filled ?? 0, unfilled: made?.unfilled ?? 0, kept: kept.size };
}

export type SlotOptions = { readonly row: HoldingRow; readonly options: { memberId: string; name: string; days: number }[] };

/** Who could take one of today's slots now: checked in, eligible, no chore today. */
export async function slotOptions(db: Database, day: Day, assignmentId: string): Promise<SlotOptions | undefined> {
  const [rows, days] = await Promise.all([liveHoldings(db, day.date, day.settings.dryRun), daysAssigned(db, day)]);
  const row = rows.find((item) => item.id === assignmentId);
  if (!row) return undefined;
  // The same seed for the whole day, so the suggestion does not change each time the dialog opens.
  const seed = `${day.date}:${assignmentId}`;
  return { row, options: replacementOptions({ holdings: holdings(rows), present: day.present, eligible: day.eligible, assignedDays: days, seed }) };
}

export type ReassignResult = { readonly ok: true } | { readonly ok: false; readonly code: "not_found" | "stale"; readonly reason: string };

/** Hand one of today's slots to a chosen member. Refused when the slot or the member's availability changed. */
export async function reassignSlot(db: Database, day: Day, input: { assignmentId: string; expectedMemberId: string | null; memberId: string }, actor: string, now: number): Promise<ReassignResult> {
  if (!day.presenceKnown) return { ok: false, code: "stale", reason: "Attendance is unavailable, so Chores can't see who is checked in." };
  const found = await slotOptions(db, day, input.assignmentId);
  if (!found) return { ok: false, code: "not_found", reason: "This chore is no longer on today's list." };
  if (found.row.memberId !== input.expectedMemberId) return { ok: false, code: "stale", reason: "Someone else changed this chore." };
  const dryRun = day.settings.dryRun;
  const [shared, state] = await Promise.all([sharedDay(db, day.date, dryRun), doneState(db, day.date, now)]);
  if (shared && (found.row.done === 1 || state.ticked.has(found.row.choreId))) return { ok: false, code: "stale", reason: "This chore is ticked Done in Notion, so nobody on it can be reassigned." };
  if (shared && !state.fresh) return { ok: false, code: "stale", reason: "Chores hasn't copied Done from Notion in the last 15 minutes, so it can't tell whether this chore is finished. Try again in a few minutes." };
  const choice = found.options.find((option) => option.memberId === input.memberId);
  if (!choice) return { ok: false, code: "stale", reason: "That member is no longer available: they checked out or took another chore." };
  const id = crypto.randomUUID();
  const taker = { memberId: choice.memberId, date: day.date, dryRun };
  const detail = JSON.stringify({ date: day.date, dryRun, slot: found.row.slot, chore: found.row.choreId, from: found.row.memberId, to: choice.memberId });
  const statements = [
    retire(db, found.row, now, taker),
    insertTaker(db, id, { date: day.date, dryRun, shared, choreId: found.row.choreId, choreName: found.row.choreName, slot: found.row.slot, memberId: choice.memberId, memberName: choice.name, now }),
    // Old layout: Discord gets a reply naming the change; the job sends it. Shared layout: the post is edited and the new
    // holder pinged in a reply. IDs only in the event, written only if the move happened.
    db.prepare("INSERT INTO chores_events(installation_id,id,kind,actor_user_id,detail_json,created_ms) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=? AND id=?)")
      .bind(installationId, crypto.randomUUID(), posts(day.settings) && !shared ? "reassign.slot.discord_pending" : "reassign.slot", actor, detail, now, installationId, id),
    ...(shared && !dryRun ? [
      ...touchLogRow(db, { date: day.date, choreId: found.row.choreId, choreName: found.row.choreName, now }),
      ...(posts(day.settings) ? [queueUpdate(db, { date: day.date, actor, now, guard: { sql: "EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=? AND id=?)", bindings: [installationId, id] } })] : []),
    ] : []),
  ];
  let results: { meta?: { changes?: number } }[];
  try { results = await db.batch(statements); }
  catch { return { ok: false, code: "stale", reason: "Someone else changed this chore." }; }
  if (results[1]?.meta?.changes !== 1) return { ok: false, code: "stale", reason: "That member is no longer available: they took another chore, or someone else changed this chore." };
  return { ok: true };
}
