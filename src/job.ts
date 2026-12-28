// chores.run, every 5 minutes: plan the day's passes when they are due, then deliver them. Each scheduler slice does one
// unit of work so it fits the Workers Free plan (about 8 D1 queries and one provider request): plan a pass, send one
// Discord message, make one Notion request, or read one page of the Chores database or the Done sync. With scheduler
// steps the job resolves { more: true } while work is left; on the cron fallback it does a few units in one run.
//
// Order: plan, Discord (the post goes out at once; links to the Chore log rows are edited in once Notion has them), Notion
// writes, then the catalogue refresh, the chore checklists, the Done sync and Missed. An unclear Discord send or Notion
// create is never repeated blindly: a Discord send waits for an Admin's Retry, and a Notion create is resolved by reading
// that day's Chore log. Editing the day's post is not a send: an edit notifies no one, so it may be tried again.
//
// Chore log layout: a day planned by 1.7.0 or later has one row per chore (chores_log_rows) with every holder in Person;
// a day planned before keeps one row per person (chores_assignments.notion_page_id) until it ends. See run.ts.
import { listActiveRosterWithLabels, listNotionPeopleAccounts, meetingsOnLocalDate, type D1Database } from "@lancerlogin/module-sdk/api";
import { readSettings, type Settings } from "./admin.ts";
import { parseSchema, readConnection, recordRefusal, type ConnectionRow } from "./connection.ts";
import { assignmentPost, editMessage, mentionsReply, replacementReply, sendMessage, updatedLine, updatedTitle, type DiscordService, type PostLine } from "./discord.ts";
import { installationId, type Database, type Statement } from "./http.ts";
import { AppError, ChoresNotion, canonicalId, copyBlocks, pageProperty, plainText, statusValue, validNotionUrl, type Schema } from "./notion.ts";
import type { NotionService } from "@lancerlogin/module-sdk/api";
import { announcedRows, listPending, listSending, mentionEvents, type ListRow, type ListRun } from "./repost.ts";
import { assignPass, loadDay, replacementPass, skipPass } from "./run.ts";
import { passTimes, toMinutes, type PassTimes } from "./schedule.ts";
import { localDate, localTime, timeZone } from "./time.ts";

export type JobServices = { readonly notion: NotionService; readonly discord: DiscordService };
export type JobContext = { readonly db: unknown; readonly services: JobServices; readonly scheduler?: { readonly steps: boolean; readonly cursor?: string } };
type Unit = "worked" | "idle";

const minute = 60_000;
const catalogEvery = 3 * 60 * minute;
const catalogStale = 6 * 60 * minute;
/**
 * Done is copied on every run of the job (Core runs it every 5 minutes), and at once after the kiosk gate acts. A little
 * under 5 minutes, so a run that comes a few seconds early doesn't skip the copy and leave 10 minutes between them.
 */
const doneEvery = 4.5 * minute;
/** Once this long has passed since the newest Chore log edit seen, no other edit from that minute can still turn up. */
const doneSettled = 15 * minute;
const deliveryDays = 7;
const cronUnits = 6;

const addDays = (date: string, days: number) => { const at = new Date(`${date}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10); };
/** An old-layout Chore log row's title: chore, slot and date. No name: the Person property says who. */
const title = (choreName: string, slot: number, date: string) => `${choreName.slice(0, 180)} #${slot + 1} – ${date}`;

/** The job handler. */
export async function choresJob(context: JobContext): Promise<{ more?: boolean }> {
  const db = context.db as Database;
  const units = context.scheduler?.steps === false ? cronUnits : 1;
  let worked = false;
  for (let index = 0; index < units; index++) {
    const unit = await step(db, context.services, Date.now());
    if (unit === "idle") return {};
    worked = true;
  }
  return worked && context.scheduler?.steps ? { more: true } : {};
}

/** One unit of work, highest priority first. */
export async function step(db: Database, services: JobServices, now: number): Promise<Unit> {
  const [settings, zone, connection, catalog] = await Promise.all([
    readSettings(db, now), timeZone(db), readConnection(db),
    db.prepare("SELECT COUNT(*) AS count, MIN(seen_ms) AS oldest FROM chores_catalog WHERE installation_id=? AND active=1").bind(installationId).first<{ count: number; oldest: number | null }>(),
  ]);
  const schema = parseSchema(connection);
  const notionOk = Boolean(schema) && !connection?.rejectionCode;
  // While off, only the Chores catalogue is kept fresh (a read of Notion), so Preview chores shows the chores as Notion has
  // them before an Admin turns Chores on. Nothing is picked, written or posted.
  if (!settings.enabled) {
    if (!notionOk) return "idle";
    return await catalogStep(db, services, schema!, connection, now, false) === "worked" ? "worked" : bodyStep(db, services, now);
  }
  const date = localDate(now, zone);

  // 1. The day's passes, when due. When the catalogue is empty or stale, or no sweep has finished since another Chores
  // database was verified (which empties it), one sweep of it runs first (finished or failed), then the pass goes ahead with
  // what is there, so an empty Chores database or a Notion outage can't hold the pass up, and a sweep part way through
  // can't pass for the whole catalogue.
  const time = localTime(now, zone);
  // Meeting mode reads today's required meetings for their start; fixed mode needs no read.
  const meetings = settings.scheduleMode === "meeting" ? await meetingsOnLocalDate(db as unknown as D1Database, installationId, date, { requiredOnly: true }) : undefined;
  const times = passTimes(settings, meetings, zone);
  const plan = times ? await duePass(db, settings, times, date, time) : undefined;
  if (plan) {
    const stale = !catalog?.count || (catalog.oldest ?? 0) < now - catalogStale;
    if (plan === "assign" && notionOk) {
      const sync = await readSync(db, "catalog");
      if (stale || !sync?.finishedMs) {
        const dueMs = now - (toMinutes(time) - toMinutes(times!.assign) + 1) * minute;
        const tried = sync?.phase !== "read" && (sync?.finishedMs ?? 0) >= dueMs;
        if (!tried) return catalogStep(db, services, schema!, connection, now, true);
      }
    }
    const day = await loadDay(db, now, date);
    const result = plan === "assign" ? await assignPass(db, day, "schedule", null, now) : await replacementPass(db, day, "schedule", null, now);
    if (!result.ok && (result.code === "no_meeting" || result.code === "no_chores" || result.code === "not_assigned")) await skipPass(db, date, plan, settings.dryRun, result.code, now);
    // Attendance away, or a stale Done copy (the Done sync below refreshes it): try the pass again on a later run.
    if (result.ok || result.code !== "attendance_unavailable" && result.code !== "done_stale") return "worked";
  }

  // 2. Discord. 3. Notion writes. 4. The catalogue and Done copies. Most slices find nothing in most of these, so one query
  // first says which have work.
  const waiting = await waitingWork(db, date, now);
  if (waiting.discord && await discordStep(db, services, settings, zone, date, now) === "worked") return "worked";
  if (!notionOk) return "idle";
  if (waiting.notion && await notionStep(db, services, schema!, connection, date, now) === "worked") return "worked";
  if (waiting.catalog && await catalogStep(db, services, schema!, connection, now, false) === "worked") return "worked";
  if (waiting.body && await bodyStep(db, services, now) === "worked") return "worked";
  // Missed last, so marking a backlog never holds the Done copy up.
  if (waiting.done && await doneStep(db, services, schema!, connection, date, now) === "worked") return "worked";
  return waiting.missed ? missedStep(db, services, schema!, connection, date, now) : "idle";
}

/**
 * Which steps may have work, in one query. Each answer covers at least everything its step looks for (the step still reads
 * its own rows and decides), so a "no" safely skips the step's queries. Keep each condition at least as wide as its step's.
 */
async function waitingWork(db: Database, date: string, now: number) {
  const due = (stream: string) => `NOT EXISTS (SELECT 1 FROM chores_sync WHERE installation_id=?1 AND stream='${stream}' AND phase<>'read' AND next_due_ms>?2)`;
  const row = await db.prepare(`SELECT
    EXISTS (SELECT 1 FROM chores_runs WHERE installation_id=?1 AND dry_run=0 AND run_date>=?3 AND (discord_state='pending' OR post_dirty=1))
      OR EXISTS (SELECT 1 FROM chores_events WHERE installation_id=?1 AND kind IN ('reassign.slot.discord_pending','${listPending}','${listSending}')) AS discord,
    EXISTS (SELECT 1 FROM chores_runs WHERE installation_id=?1 AND dry_run=0 AND status IN ('planned','delivering'))
      OR EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=?1 AND dry_run=0 AND notion_state IN ('pending','uncertain') AND run_date>=?4)
      OR EXISTS (SELECT 1 FROM chores_log_rows WHERE installation_id=?1 AND (notion_state IN ('pending','uncertain') OR notion_state='created' AND people_rev>people_synced_rev AND done=0 AND run_date>=?4)) AS notion,
    ${due("catalog")} AS catalog,
    EXISTS (SELECT 1 FROM chores_catalog WHERE installation_id=?1 AND active=1 AND edited_time IS NOT NULL AND (body_edited_time IS NULL OR body_edited_time<>edited_time)) AS body,
    ${due("done")} AS done,
    EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=?1 AND dry_run=0 AND notion_state='created' AND notion_page_id IS NOT NULL AND (done=1 AND missed='marked' OR done=0 AND missed IS NULL AND run_date<?6 AND run_date>=?5))
      OR EXISTS (SELECT 1 FROM chores_log_rows WHERE installation_id=?1 AND notion_state='created' AND notion_page_id IS NOT NULL AND (done=1 AND missed='marked' OR done=0 AND missed IS NULL AND run_date<?6 AND run_date>=?5)) AS missed`)
    .bind(installationId, now, addDays(date, -1), addDays(date, -deliveryDays), addDays(date, -missedDays), date)
    .first<Record<"discord" | "notion" | "catalog" | "body" | "done" | "missed", number>>();
  return { discord: row?.discord === 1, notion: row?.notion === 1, catalog: row?.catalog === 1, body: row?.body === 1, done: row?.done === 1, missed: row?.missed === 1 };
}

/** Which pass is due now, if any: the assignment pass from its time, the replacement pass from its time after that. */
async function duePass(db: Database, settings: Settings, times: PassTimes, date: string, time: string): Promise<"assign" | "reassign" | undefined> {
  if (time < times.assign) return undefined;
  const runs = await db.prepare("SELECT pass,status FROM chores_runs WHERE installation_id=? AND run_date=? AND dry_run=?").bind(installationId, date, settings.dryRun ? 1 : 0).all<{ pass: string; status: string }>();
  const assign = (runs.results ?? []).find((run) => run.pass === "assign");
  if (!assign) return "assign";
  if (assign.status === "skipped" || time < times.reassign) return undefined;
  return (runs.results ?? []).some((run) => run.pass === "reassign") ? undefined : "reassign";
}

// ---------------------------------------------------------------- Discord

type PostRow = { id: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: string; createdMs: number; updatedMs: number };
type ListLine = PostLine & { people: { name: string; discordUserId: string | null }[]; unfilled: number };

async function people(db: Database, date: string) {
  const roster = await listActiveRosterWithLabels(db as unknown as D1Database, installationId, date);
  return new Map(roster.map((member) => [member.id, member.discordUserId ?? null]));
}

/** The assignment post as it was planned (old layout): the rows the assignment pass created. No links. */
async function assignmentMessage(db: Database, date: string, createdMs: number) {
  const [rows, discordIds] = await Promise.all([
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,created_ms AS createdMs,updated_ms AS updatedMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND created_ms=? ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot").bind(installationId, date, createdMs).all<PostRow>(),
    people(db, date),
  ]);
  return assignmentPost(date, listLines(rows.results ?? [], new Map(), discordIds, () => true));
}

/**
 * A day's assignment rows (every one, retired included, for working out who was announced) and its chores as they stand
 * now, each linked to its Chore log row once Notion has it. Old-layout days have no such rows, so their chores aren't linked.
 */
export async function currentList(db: Database, date: string) {
  const [rows, logs, discordIds] = await Promise.all([
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,created_ms AS createdMs,updated_ms AS updatedMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot,created_ms").bind(installationId, date).all<PostRow>(),
    db.prepare("SELECT chore_page_id AS choreId,notion_url AS url FROM chores_log_rows WHERE installation_id=? AND run_date=? AND notion_state='created'").bind(installationId, date).all<{ choreId: string; url: string | null }>(),
    people(db, date),
  ]);
  const all = rows.results ?? [];
  return { all, live: all.filter((row) => row.status !== "reassigned"), urls: new Map((logs.results ?? []).map((row) => [row.choreId, row.url])), discordIds };
}

/** Post lines from live rows, grouped by chore in their order. `mention` says whose Discord ID the line may carry. */
function listLines(live: readonly PostRow[], urls: ReadonlyMap<string, string | null>, discordIds: ReadonlyMap<string, string | null>, mention: (row: PostRow) => boolean): ListLine[] {
  const lines = new Map<string, ListLine>();
  for (const row of live) {
    const line = lines.get(row.choreId) ?? { choreName: row.choreName, url: urls.get(row.choreId) ?? null, people: [], unfilled: 0 };
    if (row.memberName) line.people.push({ name: row.memberName, discordUserId: row.memberId && mention(row) ? discordIds.get(row.memberId) ?? null : null }); else line.unfilled++;
    lines.set(row.choreId, line);
  }
  return [...lines.values()];
}

/** The newest row a message read: rows made after it are left for the next one. */
const newestRow = (rows: readonly { createdMs: number }[]) => Math.max(0, ...rows.map((row) => row.createdMs));

/** The replacement reply (old layout): replacements and new unfilled rows made by the pass, and whom they replaced. */
async function replacementMessage(db: Database, date: string, createdMs: number) {
  const [rows, retired, discordIds] = await Promise.all([
    db.prepare("SELECT chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND created_ms=? ORDER BY chore_name COLLATE NOCASE,slot").bind(installationId, date, createdMs).all<PostRow>(),
    // Whom each new row replaced: the latest holder of the same slot made before the pass. Matched by slot, not by when a
    // row was last touched, since Notion work rewrites updated_ms.
    db.prepare("SELECT chore_page_id AS choreId,slot,member_name AS memberName,created_ms AS createdMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND status='reassigned' AND retired_by IS NULL AND created_ms<? ORDER BY created_ms").bind(installationId, date, createdMs).all<{ choreId: string; slot: number; memberName: string | null; createdMs: number }>(),
    people(db, date),
  ]);
  const replaced = new Map<string, string>();
  for (const row of retired.results ?? []) replaced.set(`${row.choreId}:${row.slot}`, row.memberName ?? "");
  const all = rows.results ?? [];
  const unfilled = new Map<string, number>();
  for (const row of all) if (row.status === "unfilled") unfilled.set(row.choreName, (unfilled.get(row.choreName) ?? 0) + 1);
  return replacementReply(
    all.filter((row) => row.status === "replacement").map((row) => ({ choreName: row.choreName, replacement: { name: row.memberName ?? "", discordUserId: row.memberId ? discordIds.get(row.memberId) ?? null : null }, replaces: replaced.get(`${row.choreId}:${row.slot}`) ?? "" })),
    [...unfilled].map(([choreName, count]) => ({ choreName, count })),
  );
}

/** How a failed send is kept: rate limited waits, a refusal fails, anything unclear is uncertain and never resent alone. */
function sendOutcome(discord: DiscordService, error: unknown, now: number): { state: "pending" | "failed" | "uncertain"; next: number; code: string } {
  const status = discord.providerStatus(error);
  if (status === 429) return { state: "pending", next: now + Math.max(discord.retryAfterMs(error) ?? minute, 5_000), code: "discord_429" };
  if (status !== undefined && status >= 400 && status < 500) return { state: "failed", next: 0, code: `discord_${status}` };
  return { state: "uncertain", next: 0, code: status ? `discord_${status}` : "discord_unclear" };
}

/** Discord would not let Chores edit the post: it was deleted, or the bot lost access to it. */
const postGone = (discord: DiscordService, error: unknown) => { const status = discord.providerStatus(error); return status === 403 || status === 404; };

async function discordStep(db: Database, services: JobServices, settings: Settings, zone: string, date: string, now: number): Promise<Unit> {
  // A replacement reply waits while its assignment post is still waiting to go out, so it can be a reply to it.
  const run = await db.prepare(`SELECT run_date AS date,pass,discord_nonce AS nonce,created_ms AS createdMs,log_layout AS layout FROM chores_runs r WHERE installation_id=? AND dry_run=0 AND discord_state='pending' AND next_attempt_ms<=? AND run_date>=?
    AND NOT (pass='reassign' AND EXISTS (SELECT 1 FROM chores_runs a WHERE a.installation_id=r.installation_id AND a.run_date=r.run_date AND a.pass='assign' AND a.dry_run=0 AND a.discord_state='pending')) ORDER BY run_date,pass`)
    .bind(installationId, now, addDays(date, -1)).first<{ date: string; pass: "assign" | "reassign"; nonce: string | null; createdMs: number; layout: string }>();
  if (run) {
    const key = [installationId, run.date, run.pass] as const;
    if (!settings.discordChannelId) { await db.prepare("UPDATE chores_runs SET discord_state='none',updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(now, ...key).run(); return "worked"; }
    if (!await services.discord.ready()) return "idle";
    // Claimed as uncertain before sending: if the Worker stops after Discord took the message, it is never sent again on
    // its own. Only a clear answer moves it on: sent, failed, or back to pending after a rate limit.
    const claimed = await db.prepare("UPDATE chores_runs SET discord_state='uncertain',attempts=attempts+1,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0 AND discord_state='pending'").bind(now, ...key).run();
    if (claimed.meta?.changes !== 1) return "idle";
    // Shared layout: the post is the day's chores as they stand when it goes out, linked to any Chore log rows already
    // written; it pings everyone on it. Edits keep it current from then on.
    let covered: number | null = null;
    let message: { content: string; users: string[] } | undefined;
    if (run.pass === "assign" && run.layout === "chore") {
      const list = await currentList(db, run.date);
      covered = newestRow(list.live);
      message = list.live.length ? assignmentPost(run.date, listLines(list.live, list.urls, list.discordIds, () => true)) : undefined;
    } else message = run.pass === "assign" ? await assignmentMessage(db, run.date, run.createdMs) : await replacementMessage(db, run.date, run.createdMs);
    if (!message) { await db.prepare("UPDATE chores_runs SET discord_state='none',lease_until_ms=0,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(now, ...key).run(); return "worked"; }
    const replyTo = run.pass === "reassign" ? (await db.prepare("SELECT discord_message_id AS id FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(installationId, run.date).first<{ id: string | null }>())?.id ?? undefined : undefined;
    try {
      const id = await sendMessage(services.discord, settings.discordChannelId, message, run.nonce ?? crypto.randomUUID().slice(0, 25), replyTo);
      await db.prepare("UPDATE chores_runs SET discord_state='sent',discord_message_id=?,post_body=?,post_covered_ms=?,post_gone=0,lease_until_ms=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0")
        .bind(id, covered === null ? null : message.content, covered, Date.now(), ...key).run();
    } catch (error) {
      const outcome = sendOutcome(services.discord, error, now);
      await db.prepare("UPDATE chores_runs SET discord_state=?,next_attempt_ms=?,lease_until_ms=0,last_error=?,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(outcome.state, outcome.next, outcome.code, now, ...key).run();
      if (outcome.state === "pending") return "idle";
    }
    return "worked";
  }

  // A reassignment an Operator made by hand on an old-layout day: a reply naming the change. Claimed before sending; never resent.
  const manual = await db.prepare("SELECT id,detail_json AS detail FROM chores_events WHERE installation_id=? AND kind='reassign.slot.discord_pending' AND COALESCE(json_extract(detail_json,'$.notBefore'),0)<=? ORDER BY created_ms LIMIT 1").bind(installationId, now).first<{ id: string; detail: string | null }>();
  if (!manual) return listStep(db, services, settings, zone, date, now);
  if (!settings.discordChannelId || !await services.discord.ready()) return settings.discordChannelId ? "idle" : (await markEvent(db, manual.id, "reassign.slot.discord_skipped"), "worked");
  if (!await markEvent(db, manual.id, "reassign.slot.discord_sending", "reassign.slot.discord_pending")) return "idle";
  const detail = JSON.parse(manual.detail ?? "{}") as { date?: string; chore?: string; slot?: number; from?: string | null; to?: string };
  const [rows, discordIds, assign] = await Promise.all([
    db.prepare("SELECT chore_name AS choreName,member_id AS memberId,member_name AS memberName,status FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND chore_page_id=? AND slot=? ORDER BY created_ms").bind(installationId, detail.date ?? "", detail.chore ?? "", detail.slot ?? -1).all<{ choreName: string; memberId: string | null; memberName: string | null; status: string }>(),
    people(db, detail.date ?? date),
    db.prepare("SELECT discord_message_id AS id FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(installationId, detail.date ?? "").first<{ id: string | null }>(),
  ]);
  const slot = rows.results ?? [];
  const to = slot.find((row) => row.memberId === detail.to && row.status === "replacement");
  const from = slot.find((row) => detail.from && row.memberId === detail.from);
  const message = to ? replacementReply([{ choreName: to.choreName, replacement: { name: to.memberName ?? "", discordUserId: discordIds.get(detail.to ?? "") ?? null }, replaces: from?.memberName ?? "an unfilled slot" }], []) : undefined;
  if (!message) { await markEvent(db, manual.id, "reassign.slot.discord_skipped"); return "worked"; }
  try { await sendMessage(services.discord, settings.discordChannelId, message, manual.id.replaceAll("-", "").slice(0, 25), assign?.id ?? undefined); await markEvent(db, manual.id, "reassign.slot.discord_sent"); }
  catch (error) {
    const outcome = sendOutcome(services.discord, error, now);
    // A rate limit waits its turn; anything else is not resent.
    if (outcome.state === "pending") await db.prepare("UPDATE chores_events SET kind='reassign.slot.discord_pending',detail_json=json_set(COALESCE(detail_json,'{}'),'$.notBefore',?) WHERE installation_id=? AND id=?").bind(outcome.next, installationId, manual.id).run();
    else await markEvent(db, manual.id, `reassign.slot.discord_${outcome.state}`);
    return outcome.state === "pending" ? "idle" : "worked";
  }
  return "worked";
}

type UpdateRun = ListRun & { messageId: string | null; layout: string; postBody: string | null; postGone: number };

/** Edits of the day's post that went wrong in some other way are tried this many times before the list goes as a reply. */
const editTries = 3;

/**
 * An update after the day's chores changed (kind list.discord_*): queued by the replacement pass, a hand reassignment or a
 * reshuffle on a shared-layout day, and by a reshuffle on an old-layout day. It waits while that day's post, replacement
 * reply or a hand reassignment's reply is still to go out, so it knows who those pinged.
 *
 * Shared layout, in two units: first the day's post is edited to show the chores as they stand, then a reply to it pings
 * only members newly given a chore (nobody new with Discord, no reply). When the post can't be edited (deleted, no access,
 * or a few edits went wrong), the reply is the whole list instead, as an old-layout day's is. The reply is claimed before
 * sending, with the time, so a send Discord doesn't confirm still counts as having pinged; it is never resent.
 */
async function listStep(db: Database, services: JobServices, settings: Settings, zone: string, date: string, now: number): Promise<Unit> {
  // A send claimed and never finished (the Worker stopped) is unclear after a while: never resent, and it stops blocking.
  const stuck = await db.prepare("UPDATE chores_events SET kind='list.discord_uncertain' WHERE installation_id=? AND kind=? AND COALESCE(json_extract(detail_json,'$.sentMs'),0)<?").bind(installationId, listSending, now - 10 * minute).run();
  if (stuck.meta?.changes) return "worked";
  const list = await db.prepare(`SELECT id,run_date AS date,detail_json AS detail FROM chores_events e WHERE installation_id=? AND kind=? AND COALESCE(json_extract(detail_json,'$.notBefore'),0)<=?
    AND NOT EXISTS (SELECT 1 FROM chores_runs r WHERE r.installation_id=e.installation_id AND r.run_date=e.run_date AND r.dry_run=0 AND r.discord_state='pending')
    AND NOT EXISTS (SELECT 1 FROM chores_events s WHERE s.installation_id=e.installation_id AND s.kind IN ('reassign.slot.discord_pending','reassign.slot.discord_sending') AND json_extract(s.detail_json,'$.date')=e.run_date)
    ORDER BY created_ms LIMIT 1`).bind(installationId, listPending, now).first<{ id: string; date: string; detail: string | null }>();
  if (!list) return editStep(db, services, settings, zone, date, now);
  if (!settings.discordChannelId) { await markEvent(db, list.id, "list.discord_skipped"); return "worked"; }
  if (!await services.discord.ready()) return "idle";
  const claimed = await db.prepare("UPDATE chores_events SET kind=?,detail_json=json_set(COALESCE(detail_json,'{}'),'$.sentMs',?) WHERE installation_id=? AND id=? AND kind=?").bind(listSending, now, installationId, list.id, listPending).run();
  if (claimed.meta?.changes !== 1) return "idle";
  /** Put the update back to wait, nothing sent: for the next unit, or after `notBefore`. */
  const back = (notBefore = 0, tries?: number) => db.prepare(`UPDATE chores_events SET kind=?,detail_json=json_remove(json_set(COALESCE(detail_json,'{}'),'$.notBefore',?${tries === undefined ? "" : ",'$.editTries',?"}),'$.sentMs') WHERE installation_id=? AND id=?`)
    .bind(...[listPending, notBefore, ...(tries === undefined ? [] : [tries]), installationId, list.id]);
  // Reading fails before anything is sent: put the update back to wait for the next run.
  const reads = Promise.all([
    db.prepare("SELECT pass,created_ms AS createdMs,discord_state AS discordState,discord_message_id AS messageId,log_layout AS layout,post_body AS postBody,post_covered_ms AS coveredMs,post_gone AS postGone FROM chores_runs WHERE installation_id=? AND run_date=? AND dry_run=0").bind(installationId, list.date).all<UpdateRun>(),
    currentList(db, list.date),
    mentionEvents(db, list.date),
  ]);
  let read: Awaited<typeof reads>;
  try { read = await reads; }
  catch (error) { await back().run(); throw error; }
  const [runs, current, events] = read;
  const { all, live, urls, discordIds } = current;
  const assign = (runs.results ?? []).find((run) => run.pass === "assign");
  const shared = assign?.layout === "chore";
  const tries = Number((JSON.parse(list.detail ?? "{}") as { editTries?: unknown }).editTries) || 0;
  const editable = shared && assign!.discordState === "sent" && Boolean(assign!.messageId) && !assign!.postGone && tries < editTries;

  // Shared layout, first unit: the post shows the chores as they stand now.
  if (editable) {
    const lines = listLines(live, urls, discordIds, () => true);
    const body = lines.length ? assignmentPost(list.date, lines).content : "";
    if (body && body !== assign!.postBody) {
      try {
        await editMessage(services.discord, settings.discordChannelId, assign!.messageId!, assignmentPost(list.date, lines, undefined, updatedLine(now, zone)).content);
        await db.batch([...recordEdit(db, list.date, assign!.postBody, body, now), back()]);
        return "worked";
      } catch (error) {
        if (postGone(services.discord, error)) {
          await db.batch([db.prepare("UPDATE chores_runs SET post_gone=1 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(installationId, list.date), back()]);
          return "worked";
        }
        const status = services.discord.providerStatus(error);
        if (status === 429) { await back(now + Math.max(services.discord.retryAfterMs(error) ?? minute, 5_000)).run(); return "idle"; }
        // Unclear or refused otherwise: an edit pings no one, so it is tried again a little later, a few times.
        await back(now + minute, tries + 1).run();
        return "idle";
      }
    }
  }

  // The post went out unclearly and has no ID yet: the update waits (an Admin's Retry sends the post with the chores as they
  // stand), rather than being dropped and never pinging the new holder. Only for today and yesterday.
  if (assign && !assign.messageId && assign.discordState === "uncertain" && list.date >= addDays(date, -1)) { await back(now + 5 * minute).run(); return "idle"; }
  // The newest row this update shows: rows made after it (a change committing meanwhile) are left for the next update.
  await db.prepare("UPDATE chores_events SET detail_json=json_set(detail_json,'$.coveredMs',?) WHERE installation_id=? AND id=?").bind(newestRow(all), installationId, list.id).run();
  const announced = announcedRows((runs.results ?? []).map((run) => ({ pass: run.pass, createdMs: run.createdMs, discordState: run.discordState, coveredMs: run.layout === "chore" ? run.coveredMs : null })), all as unknown as ListRow[], events.results ?? []);
  if (!live.length || !assign?.messageId) { await markEvent(db, list.id, "list.discord_skipped"); return "worked"; }
  const fresh = (row: PostRow) => !announced.has(row.id);
  let message: { content: string; users: string[] } | undefined;
  if (editable) {
    // Shared layout, second unit: only the mentions of members newly given a chore.
    message = mentionsReply(live.filter((row) => row.memberId && row.status !== "unfilled" && fresh(row)).map((row) => discordIds.get(row.memberId!) ?? "").filter(Boolean));
    if (!message) { await markEvent(db, list.id, "list.discord_skipped"); return "worked"; }
  } else message = assignmentPost(list.date, listLines(live, urls, discordIds, fresh), updatedTitle(list.date));
  try {
    await sendMessage(services.discord, settings.discordChannelId, message, list.id.replaceAll("-", "").slice(0, 25), assign.messageId);
    await markEvent(db, list.id, "list.discord_sent");
  } catch (error) {
    const outcome = sendOutcome(services.discord, error, now);
    if (outcome.state === "pending") await db.prepare("UPDATE chores_events SET kind=?,detail_json=json_remove(json_set(COALESCE(detail_json,'{}'),'$.notBefore',?),'$.sentMs') WHERE installation_id=? AND id=?").bind(listPending, outcome.next, installationId, list.id).run();
    else await markEvent(db, list.id, `list.discord_${outcome.state}`);
    return outcome.state === "pending" ? "idle" : "worked";
  }
  return "worked";
}

/**
 * Record an edit of the day's post, only over the post_body it was computed from (compare and set). When another run edited
 * the post meanwhile, which of the two edits Discord kept is unknown: the record is cleared and the post marked dirty, so the
 * next unit edits it again with the chores as they stand then.
 */
function recordEdit(db: Database, date: string, read: string | null, body: string, now: number): Statement[] {
  return [
    db.prepare("UPDATE chores_runs SET post_body=?,post_edited_ms=?,post_edit_tries=0,post_retry_ms=0 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND post_body IS ?").bind(body, now, installationId, date, read),
    db.prepare("UPDATE chores_runs SET post_body=NULL,post_dirty=1 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND post_body IS NOT ?").bind(installationId, date, body),
  ];
}

/** Failed edits of the post's links are tried this many times, a minute apart; a rate limit waits and isn't counted. */
const linkEditTries = 3;

/**
 * Links in the day's post (shared layout): once the day's Chore log rows are written, the post is edited so each chore
 * links to its row. Waits while a row is still being written, so one edit adds them all, and while an update is queued
 * (it edits the post itself). An edit pings no one; a rate limit waits for Discord's Retry-After, and an edit that fails
 * otherwise is tried again a minute later, a few times.
 */
async function editStep(db: Database, services: JobServices, settings: Settings, zone: string, date: string, now: number): Promise<Unit> {
  if (!settings.discordChannelId) return "idle";
  const run = await db.prepare(`SELECT run_date AS date,discord_message_id AS messageId,post_body AS postBody FROM chores_runs r WHERE installation_id=? AND pass='assign' AND dry_run=0 AND log_layout='chore' AND post_dirty=1 AND post_retry_ms<=?
    AND discord_state='sent' AND discord_message_id IS NOT NULL AND post_gone=0 AND run_date>=?
    AND NOT EXISTS (SELECT 1 FROM chores_log_rows l WHERE l.installation_id=r.installation_id AND l.run_date=r.run_date AND l.notion_state IN ('pending','uncertain'))
    AND NOT EXISTS (SELECT 1 FROM chores_events e WHERE e.installation_id=r.installation_id AND e.run_date=r.run_date AND e.kind IN (?,?))
    ORDER BY run_date LIMIT 1`).bind(installationId, now, addDays(date, -1), listPending, listSending).first<{ date: string; messageId: string; postBody: string | null }>();
  if (!run || !await services.discord.ready()) return "idle";
  const key = [installationId, run.date] as const;
  const claimed = await db.prepare("UPDATE chores_runs SET post_dirty=0 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND post_dirty=1").bind(...key).run();
  if (claimed.meta?.changes !== 1) return "idle";
  const { live, urls, discordIds } = await currentList(db, run.date);
  const lines = listLines(live, urls, discordIds, () => true);
  const body = lines.length ? assignmentPost(run.date, lines).content : "";
  if (!body || body === run.postBody) return "worked";
  try {
    await editMessage(services.discord, settings.discordChannelId, run.messageId, assignmentPost(run.date, lines, undefined, updatedLine(now, zone)).content);
    await db.batch(recordEdit(db, run.date, run.postBody, body, now));
  } catch (error) {
    if (postGone(services.discord, error)) { await db.prepare("UPDATE chores_runs SET post_gone=1 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(...key).run(); return "worked"; }
    if (services.discord.providerStatus(error) === 429) {
      await db.prepare("UPDATE chores_runs SET post_dirty=1,post_retry_ms=? WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(now + Math.max(services.discord.retryAfterMs(error) ?? minute, 5_000), ...key).run();
      return "idle";
    }
    // Unclear, a 5xx or another refusal: the links still belong in the post, so it stays dirty for a few more tries.
    await db.prepare("UPDATE chores_runs SET post_dirty=CASE WHEN post_edit_tries+1<? THEN 1 ELSE 0 END,post_edit_tries=post_edit_tries+1,post_retry_ms=? WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0")
      .bind(linkEditTries, now + minute, ...key).run();
    return "idle";
  }
  return "worked";
}

async function markEvent(db: Database, id: string, kind: string, from?: string): Promise<boolean> {
  const result = await db.prepare(`UPDATE chores_events SET kind=? WHERE installation_id=? AND id=?${from ? " AND kind=?" : ""}`).bind(...[kind, installationId, id, ...(from ? [from] : [])]).run();
  return result.meta?.changes === 1;
}

/** A Chore log row was written for the day: its link belongs in the day's post, which gets the full tries again (N37). */
const postDirty = (db: Database, date: string) =>
  db.prepare("UPDATE chores_runs SET post_dirty=1,post_edit_tries=0 WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0 AND log_layout='chore'").bind(installationId, date);

// ---------------------------------------------------------------- Notion

type LogRow = { id: string; date: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: string; notionState: string; notionPageId: string | null; retiredBy?: string | null };
type SharedRow = { rowId: number; date: string; choreId: string; choreName: string; pageId: string | null; rev: number };

const failure = (error: unknown) => error instanceof AppError ? error : undefined;
const refused = (code: string) => code === "notion_401" || code === "notion_403" || code === "notion_404";

/** A failed write's row: an old-layout assignment by its ID, or a shared Chore log row by its rowid. */
type Target = { readonly table: "chores_assignments" | "chores_log_rows"; readonly id: string | number; readonly create: boolean };

/** Record what a failed Notion call means and whether the job should stop trying for now. */
async function notionError(db: Database, connection: ConnectionRow | null, error: unknown, now: number, row?: Target): Promise<void> {
  const known = failure(error);
  if (!known) throw error;
  if (refused(known.code)) { await recordRefusal(db, connection, known.code, now); return; }
  if (known.code === "notion_429" || known.code === "delivery_paused" || known.code === "notion_call_limit") return;
  if (!row) return;
  const state = row.create && known.uncertain ? "uncertain" : "failed";
  await db.prepare(`UPDATE ${row.table} SET notion_state=CASE WHEN attempts>=4 OR ?='uncertain' THEN ? ELSE notion_state END,attempts=attempts+1,last_error=?,updated_ms=? WHERE installation_id=? AND ${row.table === "chores_log_rows" ? "rowid" : "id"}=?`)
    .bind(state, state, known.code, now, installationId, row.id).run();
}

/** A Status option for an old-layout row that 1.7.0 no longer asks for: used while the saved layout still has it. */
const oldStatus = (schema: Schema, name: string, fallback: string | undefined) => hasStatus(schema, name) ? statusValue(schema, name) : fallback ? statusValue(schema, fallback) : undefined;

/** An old-layout Chore log row's properties for one holder. Person is set only for a member matched to a Notion account. */
function logProperties(schema: Schema, row: LogRow, notionUserId: string | undefined) {
  const map = schema.log.properties;
  return {
    [map.name.id]: { title: [{ type: "text", text: { content: title(row.choreName, row.slot, row.date) } }] },
    [map.date.id]: { date: { start: row.date } },
    [map.chore.id]: { relation: [{ id: row.choreId }] },
    ...(notionUserId ? { [map.person.id]: { people: [{ object: "user", id: notionUserId }] } } : {}),
    [map.status.id]: row.status === "replacement" ? oldStatus(schema, "Replacement", "Assigned")! : statusValue(schema, "Assigned"),
    [map.assignedBy.id]: { rich_text: [{ type: "text", text: { content: "LancerLogin Chores" } }] },
  };
}

/** Person for a shared row: everyone holding the chore who is matched to a Notion account, each once. */
const personValue = (users: readonly string[]) => ({ people: users.map((id) => ({ object: "user", id })) });

/** A shared Chore log row's properties: titled just by the chore; Person lists every matched holder. */
function sharedProperties(schema: Schema, row: SharedRow, users: readonly string[]) {
  const map = schema.log.properties;
  return {
    [map.name.id]: { title: [{ type: "text", text: { content: row.choreName.slice(0, 200) } }] },
    [map.date.id]: { date: { start: row.date } },
    [map.chore.id]: { relation: [{ id: row.choreId }] },
    ...(users.length ? { [map.person.id]: personValue(users) } : {}),
    [map.status.id]: statusValue(schema, "Assigned"),
    [map.assignedBy.id]: { rich_text: [{ type: "text", text: { content: "LancerLogin Chores" } }] },
  };
}

/** The Notion accounts of a shared row's holders now, read from D1 each time, so a later write carries the full list. */
async function holderAccounts(db: Database, row: Pick<SharedRow, "date" | "choreId">): Promise<{ holders: number; users: string[] }> {
  const [holders, accounts] = await Promise.all([
    db.prepare("SELECT member_id AS memberId FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND chore_page_id=? AND status IN ('assigned','replacement') AND member_id IS NOT NULL ORDER BY slot,created_ms").bind(installationId, row.date, row.choreId).all<{ memberId: string }>(),
    listNotionPeopleAccounts(db as unknown as D1Database, installationId),
  ]);
  const byMember = new Map((accounts ?? []).filter((person) => person.matched && person.memberId).map((person) => [person.memberId!, person.notionUserId]));
  const users = [...new Set((holders.results ?? []).map((holder) => canonicalId(byMember.get(holder.memberId))).filter((id): id is string => Boolean(id)))];
  return { holders: (holders.results ?? []).length, users };
}

/**
 * Read a day's Chore log rows and adopt any that belong to a row still waiting: an old-layout holder's by the same title and
 * Chore, a shared row's by its Chore (one row per chore per day). Run before the first create of a pass and for every
 * uncertain create, so a row Notion made but did not confirm is never made twice. Older holders adopt first, so a holder
 * retired while its create was unclear keeps its own row (and gets its Status update queued) instead of the replacement in
 * the same slot taking it.
 */
async function reconcile(db: Database, client: ChoresNotion, schema: Schema, date: string, now: number): Promise<void> {
  const page = await client.query("log", 100, undefined, { property: schema.log.properties.date.id, date: { equals: date } });
  const found = new Map<string, { id: string; chores: Set<string> }[]>();
  const byChore = new Map<string, { id: string; url: string | null }[]>();
  for (const result of page.results) {
    const name = plainText(pageProperty(result, schema.log.properties.name)?.title);
    const id = canonicalId(result?.id);
    const chores = new Set(((pageProperty(result, schema.log.properties.chore)?.relation ?? []) as { id?: string }[]).map((item) => canonicalId(item?.id)).filter((item): item is string => Boolean(item)));
    if (!id || result?.in_trash || result?.archived) continue;
    found.set(name, [...(found.get(name) ?? []), { id, chores }]);
    for (const chore of chores) byChore.set(chore, [...(byChore.get(chore) ?? []), { id, url: validNotionUrl(result?.url) ?? null }]);
  }
  const [waiting, adopted, waitingShared, adoptedShared] = await Promise.all([
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,status,notion_state AS notionState,updated_ms AS updatedMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND notion_page_id IS NULL AND (notion_state IN ('pending','uncertain') AND status IN ('assigned','replacement') OR notion_state='uncertain' AND status='reassigned') ORDER BY created_ms,id")
      .bind(installationId, date).all<{ id: string; choreId: string; choreName: string; slot: number; status: string; notionState: string; updatedMs: number }>(),
    db.prepare("SELECT notion_page_id AS pageId FROM chores_assignments WHERE installation_id=? AND run_date=? AND notion_page_id IS NOT NULL").bind(installationId, date).all<{ pageId: string }>(),
    db.prepare("SELECT rowid AS rowId,chore_page_id AS choreId,notion_state AS notionState,updated_ms AS updatedMs FROM chores_log_rows WHERE installation_id=? AND run_date=? AND notion_page_id IS NULL AND notion_state IN ('pending','uncertain') ORDER BY chore_name COLLATE NOCASE")
      .bind(installationId, date).all<{ rowId: number; choreId: string; notionState: string; updatedMs: number }>(),
    db.prepare("SELECT notion_page_id AS pageId FROM chores_log_rows WHERE installation_id=? AND run_date=? AND notion_page_id IS NOT NULL").bind(installationId, date).all<{ pageId: string }>(),
  ]);
  const taken = new Set([...(adopted.results ?? []), ...(adoptedShared.results ?? [])].map((row) => canonicalId(row.pageId)));
  const statements: Statement[] = [];
  for (const row of waiting.results ?? []) {
    const chore = canonicalId(row.choreId) ?? row.choreId;
    const match = (found.get(title(row.choreName, row.slot, date)) ?? []).find((item) => !taken.has(item.id) && item.chores.has(chore));
    const retired = row.status === "reassigned";
    if (match) {
      taken.add(match.id);
      // A retired holder's row still says Assigned: queue its Status update.
      statements.push(db.prepare("UPDATE chores_assignments SET notion_page_id=?,notion_state=?,updated_ms=? WHERE installation_id=? AND id=?").bind(match.id, retired ? "pending" : "created", now, installationId, row.id));
    } else if (row.notionState === "uncertain" && !page.next && row.updatedMs <= now - settleMs) {
      // A complete read without it means Notion did not make it: create it again, or, for a retired holder, nothing to do.
      statements.push(db.prepare("UPDATE chores_assignments SET notion_state=?,updated_ms=? WHERE installation_id=? AND id=? AND notion_state='uncertain'").bind(retired ? "skipped" : "pending", now, installationId, row.id));
    }
  }
  for (const row of waitingShared.results ?? []) {
    const match = (byChore.get(canonicalId(row.choreId) ?? row.choreId) ?? []).find((item) => !taken.has(item.id));
    if (match) {
      taken.add(match.id);
      // Who Notion shows on it is unknown: Person is written again from the holders now.
      statements.push(
        db.prepare("UPDATE chores_log_rows SET notion_page_id=?,notion_url=?,notion_state='created',people_synced_rev=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND rowid=? AND notion_page_id IS NULL").bind(match.id, match.url, now, installationId, row.rowId),
        postDirty(db, date),
      );
    } else if (row.notionState === "uncertain" && !page.next && row.updatedMs <= now - settleMs) {
      // Not made: create it again, unless it has used up its tries (then it fails, so the day can finish without it).
      statements.push(db.prepare(`UPDATE chores_log_rows SET notion_state=CASE WHEN attempts>=${sharedCreateTries} THEN 'failed' ELSE 'pending' END,updated_ms=? WHERE installation_id=? AND rowid=? AND notion_state='uncertain'`).bind(now, installationId, row.rowId));
    }
  }
  if (statements.length) await db.batch(statements);
}

/** An unclear create is read back only after this long, so a row Notion is still making shows up first. */
const settleMs = minute;
/** How long one job run holds a shared row while it writes Person, so two runs never write it at once. */
const personLeaseMs = minute;

async function notionStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  const since = addDays(date, -deliveryDays);
  const client = new ChoresNotion(services.notion);
  const [planned, uncertain, work, sharedUncertain, sharedWork, personWork] = await Promise.all([
    db.prepare("SELECT run_date AS date,pass FROM chores_runs WHERE installation_id=? AND dry_run=0 AND status='planned' AND run_date>=? ORDER BY run_date,pass").bind(installationId, since).first<{ date: string; pass: string }>(),
    db.prepare("SELECT run_date AS date,MAX(updated_ms) AS latest FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='uncertain' AND run_date>=? GROUP BY run_date ORDER BY run_date LIMIT 1").bind(installationId, since).first<{ date: string; latest: number }>(),
    db.prepare("SELECT id,run_date AS date,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,notion_state AS notionState,notion_page_id AS notionPageId,retired_by AS retiredBy FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='pending' AND run_date>=? AND attempts<5 ORDER BY run_date,CASE status WHEN 'reassigned' THEN 1 ELSE 0 END,chore_name COLLATE NOCASE,slot LIMIT 1").bind(installationId, since).first<LogRow>(),
    db.prepare("SELECT run_date AS date,MAX(updated_ms) AS latest FROM chores_log_rows WHERE installation_id=? AND notion_state='uncertain' AND run_date>=? GROUP BY run_date ORDER BY run_date LIMIT 1").bind(installationId, since).first<{ date: string; latest: number }>(),
    db.prepare(`SELECT rowid AS rowId,run_date AS date,chore_page_id AS choreId,chore_name AS choreName,notion_page_id AS pageId,people_rev AS rev FROM chores_log_rows WHERE installation_id=? AND notion_state='pending' AND run_date>=? AND attempts<${sharedCreateTries} ORDER BY run_date,chore_name COLLATE NOCASE LIMIT 1`).bind(installationId, since).first<SharedRow>(),
    db.prepare("SELECT rowid AS rowId,run_date AS date,chore_page_id AS choreId,chore_name AS choreName,notion_page_id AS pageId,people_rev AS rev FROM chores_log_rows WHERE installation_id=? AND notion_state='created' AND notion_page_id IS NOT NULL AND people_rev>people_synced_rev AND done=0 AND people_lease_ms<? AND run_date>=? ORDER BY run_date,chore_name COLLATE NOCASE LIMIT 1").bind(installationId, now, since).first<SharedRow>(),
  ]);

  // Reading a day's log. A failed read charges no row: it is tried again at the next interval.
  const read = async (day: string) => {
    try { await reconcile(db, client, schema, day, now); return true; }
    catch (error) { await notionError(db, connection, error, now); return false; }
  };
  // A pass's first Notion step reads the day's log, then the pass is delivering.
  if (planned) {
    if (!await read(planned.date)) return "idle";
    await db.prepare("UPDATE chores_runs SET status='delivering',updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0 AND status='planned'").bind(now, installationId, planned.date, planned.pass).run();
    return "worked";
  }
  // While any create is unclear, nothing new is created that day: the read decides first.
  const unclear = [uncertain, sharedUncertain].filter((item): item is { date: string; latest: number } => Boolean(item)).sort((a, b) => a.date.localeCompare(b.date) || b.latest - a.latest)[0];
  if (unclear) {
    if (unclear.latest > now - settleMs) return "idle";
    return await read(unclear.date) ? "worked" : "idle";
  }
  if (work) {
    if (work.status === "reassigned") {
      // A reshuffle takes the row out of the log (Notion's trash keeps it for 30 days); otherwise it says Reassigned. A
      // reshuffled row ticked Done since the last copy is left in the log, Done, and kept as Done here.
      try {
        if (work.notionPageId && work.retiredBy === "reshuffle") {
          const page = await client.logPage(work.notionPageId);
          if (pageProperty(page, schema.log.properties.done)?.checkbox === true) {
            await db.prepare("UPDATE chores_assignments SET done=1,done_synced_ms=?,notion_state='created',retired_by=NULL,last_error=NULL,updated_ms=? WHERE installation_id=? AND id=? AND status='reassigned'").bind(now, now, installationId, work.id).run();
            return "worked";
          }
          await client.trashLogPage(work.notionPageId);
          await db.prepare("DELETE FROM chores_assignments WHERE installation_id=? AND id=? AND status='reassigned' AND retired_by='reshuffle'").bind(installationId, work.id).run();
          return "worked";
        }
        // 1.7.0 dropped the Reassigned option: once an Admin verifies again without it, the old row is left as it is.
        const reassigned = oldStatus(schema, "Reassigned (not checked in)", undefined);
        if (work.notionPageId && reassigned) await client.updateLogRow(schema, work.notionPageId, { [schema.log.properties.status.id]: reassigned });
      }
      catch (error) { await notionError(db, connection, error, now, { table: "chores_assignments", id: work.id, create: false }); return "idle"; }
      await db.prepare("UPDATE chores_assignments SET notion_state='created',last_error=NULL,updated_ms=? WHERE installation_id=? AND id=? AND status='reassigned'").bind(now, installationId, work.id).run();
      return "worked";
    }
    const accounts = await listNotionPeopleAccounts(db as unknown as D1Database, installationId);
    const account = (accounts ?? []).find((person) => person.matched && person.memberId === work.memberId)?.notionUserId;
    // Mark the create before sending: a crash in between leaves it uncertain, resolved by the next read of the day's log.
    // A row retired since it was picked here (now Reassigned or skipped) is left alone.
    const marked = await db.prepare("UPDATE chores_assignments SET notion_state='uncertain',updated_ms=? WHERE installation_id=? AND id=? AND notion_state='pending' AND status IN ('assigned','replacement')").bind(now, installationId, work.id).run();
    if (marked.meta?.changes !== 1) return "worked";
    try {
      const created = await client.createLogRow(schema, logProperties(schema, work, account));
      // Retired while the create was in flight: the new row still says Assigned, so queue its Status update.
      await db.prepare("UPDATE chores_assignments SET notion_page_id=?,notion_state=CASE WHEN status='reassigned' THEN 'pending' ELSE 'created' END,last_error=NULL,updated_ms=? WHERE installation_id=? AND id=?").bind(created.id, Date.now(), installationId, work.id).run();
      return "worked";
    } catch (error) {
      const known = failure(error);
      // A create Notion surely refused goes back to waiting (or fails after a few tries); an unclear one stays uncertain.
      if (known && !known.uncertain) await db.prepare("UPDATE chores_assignments SET notion_state=CASE WHEN status='reassigned' THEN 'skipped' ELSE 'pending' END,updated_ms=? WHERE installation_id=? AND id=?").bind(now, installationId, work.id).run();
      await notionError(db, connection, error, now, { table: "chores_assignments", id: work.id, create: true });
      return "idle";
    }
  }
  if (sharedWork) return createShared(db, client, schema, connection, sharedWork, now);
  if (personWork) return writePerson(db, client, schema, connection, personWork, now);
  // A row whose creates have used up their tries fails, so the day's link edit and the run can finish without it.
  await db.prepare(`UPDATE chores_log_rows SET notion_state='failed',updated_ms=? WHERE installation_id=? AND notion_state='pending' AND attempts>=${sharedCreateTries}`).bind(now, installationId).run();
  // Nothing left to write: passes that were delivering are done.
  const finished = await db.prepare(`UPDATE chores_runs SET status='done',updated_ms=? WHERE installation_id=? AND dry_run=0 AND status='delivering'
    AND NOT EXISTS (SELECT 1 FROM chores_assignments a WHERE a.installation_id=chores_runs.installation_id AND a.run_date=chores_runs.run_date AND a.dry_run=0 AND a.notion_state IN ('pending','uncertain'))
    AND NOT EXISTS (SELECT 1 FROM chores_log_rows l WHERE l.installation_id=chores_runs.installation_id AND l.run_date=chores_runs.run_date AND l.notion_state IN ('pending','uncertain'))`).bind(now, installationId).run();
  return finished.meta?.changes ? "worked" : "idle";
}

/** A shared row's create is tried this many times (each an attempt that failed or was unclear), then it fails. */
const sharedCreateTries = 5;

/** The chore's checklist copy for a new row, when one is stored: blocks copyBlocks built from the chore page's body. */
const storedBody = (json: string | null | undefined): Record<string, unknown>[] | undefined => {
  if (!json) return undefined;
  try { const blocks = JSON.parse(json); return Array.isArray(blocks) && blocks.length ? blocks : undefined; } catch { return undefined; }
};

/**
 * Create one shared Chore log row: titled by the chore, every matched holder in Person, Status Assigned, and the chore's
 * checklist copy as its body when one is stored. A chore nobody holds any more gets no row. Marked uncertain before
 * sending, as an old-layout create is; the day's next read adopts a row Notion made but did not confirm.
 */
async function createShared(db: Database, client: ChoresNotion, schema: Schema, connection: ConnectionRow | null, row: SharedRow, now: number): Promise<Unit> {
  const [{ holders, users }, catalog] = await Promise.all([
    holderAccounts(db, row),
    db.prepare("SELECT body_json AS body FROM chores_catalog WHERE installation_id=? AND page_id=?").bind(installationId, row.choreId).first<{ body: string | null }>(),
  ]);
  if (!holders) {
    await db.prepare("UPDATE chores_log_rows SET notion_state='skipped',updated_ms=? WHERE installation_id=? AND rowid=? AND notion_state='pending' AND people_rev=?").bind(now, installationId, row.rowId, row.rev).run();
    return "worked";
  }
  const marked = await db.prepare("UPDATE chores_log_rows SET notion_state='uncertain',updated_ms=? WHERE installation_id=? AND rowid=? AND notion_state='pending'").bind(now, installationId, row.rowId).run();
  if (marked.meta?.changes !== 1) return "worked";
  const body = storedBody(catalog?.body);
  try {
    let created;
    try { created = await client.createLogRow(schema, sharedProperties(schema, row, users), body); }
    catch (error) {
      // Notion refused the create outright (a 400 creates nothing): the checklist may be what it refused, so try once
      // without it rather than fail the chore's row every day.
      if (!body || !client.canReadBodies || failure(error)?.code !== "notion_400" || failure(error)?.uncertain) throw error;
      created = await client.createLogRow(schema, sharedProperties(schema, row, users));
    }
    await db.batch([
      // Person as of the revision read before the holders: a change made meanwhile is written next.
      db.prepare("UPDATE chores_log_rows SET notion_page_id=?,notion_url=?,notion_state='created',people_synced_rev=MAX(people_synced_rev,?),last_error=NULL,updated_ms=? WHERE installation_id=? AND rowid=?")
        .bind(created.id, created.url ?? null, row.rev, Date.now(), installationId, row.rowId),
      postDirty(db, row.date),
    ]);
    return "worked";
  } catch (error) {
    const known = failure(error);
    if (known && !known.uncertain) await db.prepare("UPDATE chores_log_rows SET notion_state='pending',updated_ms=? WHERE installation_id=? AND rowid=?").bind(now, installationId, row.rowId).run();
    await notionError(db, connection, error, now, { table: "chores_log_rows", id: row.rowId, create: true });
    return "idle";
  }
}

/**
 * Write Person on a shared row after its holders changed: the full list from D1 now, under a short lease so two runs never
 * write one row at once. Writing the same Person twice is harmless. A row Notion keeps refusing is given up after a few tries.
 */
async function writePerson(db: Database, client: ChoresNotion, schema: Schema, connection: ConnectionRow | null, row: SharedRow, now: number): Promise<Unit> {
  const claimed = await db.prepare("UPDATE chores_log_rows SET people_lease_ms=? WHERE installation_id=? AND rowid=? AND people_lease_ms<? AND people_rev>people_synced_rev AND done=0").bind(now + personLeaseMs, installationId, row.rowId, now).run();
  if (claimed.meta?.changes !== 1) return "idle";
  const { users } = await holderAccounts(db, row);
  try {
    // Never change who is on a row ticked Done: read Done first, since the copy may be up to 5 minutes old. Ticked, the
    // change is dropped and the tick copied to the row and its holders as the Done copy would.
    const page = await client.logPage(row.pageId!);
    if (pageProperty(page, schema.log.properties.done)?.checkbox === true) {
      await db.batch([
        db.prepare("UPDATE chores_log_rows SET done=1,done_synced_ms=?,people_synced_rev=people_rev,people_lease_ms=0,updated_ms=? WHERE installation_id=? AND rowid=?").bind(now, now, installationId, row.rowId),
        db.prepare("UPDATE chores_assignments SET done=1,done_synced_ms=? WHERE installation_id=? AND run_date=? AND chore_page_id=? AND dry_run=0 AND status IN ('assigned','replacement')").bind(now, installationId, row.date, row.choreId),
      ]);
      return "worked";
    }
    await client.updateLogRow(schema, row.pageId!, { [schema.log.properties.person.id]: personValue(users) });
    await db.prepare("UPDATE chores_log_rows SET people_synced_rev=MAX(people_synced_rev,?),people_lease_ms=0,attempts=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND rowid=?").bind(row.rev, now, installationId, row.rowId).run();
    return "worked";
  } catch (error) {
    const known = failure(error);
    if (!known) throw error;
    await db.prepare("UPDATE chores_log_rows SET people_lease_ms=0 WHERE installation_id=? AND rowid=?").bind(installationId, row.rowId).run();
    // 401 and 403 are about the whole connection; a 404 here is this row (deleted in Notion), counted like any other refusal.
    if (known.code === "notion_401" || known.code === "notion_403" || known.code === "notion_429" || known.uncertain || transientCodes.includes(known.code)) { await notionError(db, connection, error, now); return "idle"; }
    await db.prepare("UPDATE chores_log_rows SET attempts=attempts+1,people_synced_rev=CASE WHEN attempts>=4 THEN people_rev ELSE people_synced_rev END,last_error=?,updated_ms=? WHERE installation_id=? AND rowid=?").bind(known.code, now, installationId, row.rowId).run();
    return "idle";
  }
}

// ---------------------------------------------------------------- Missed

/** How far back past days are marked Missed: the same 30 days the Done copy reads, so a late tick is always seen. */
const missedDays = 30;

/** A row Notion keeps refusing is given up after this many tries, each in a later run. */
const missedTries = 3;

type MissedRow = { id: string | number; status: string; pageId: string; missed: string | null; attempts: number; table: "chores_assignments" | "chores_log_rows" };

/**
 * One Status update per unit: a past day's chore whose Done is still empty says Missed in the Chore log, and a Missed row
 * ticked Done since says Assigned again (an old-layout Replacement row says Replacement while that option is saved). Shared
 * rows and old-layout rows from the last 30 days are both marked. `missed` records what was last written ('marked' for
 * Missed), or that the row is gone ('failed', never tried again). Writing the same Status twice is harmless, so a Worker
 * that stops between the write and the record just writes it again. Nothing happens until the Chore log's Status has a
 * Missed option. Any failure ends the run's Missed work, so the rest of the job goes on and a whole-database problem fails no rows.
 */
async function missedStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  if (!hasStatus(schema, "Missed")) return "idle";
  const since = addDays(date, -missedDays);
  const [old, shared] = await Promise.all([
    db.prepare(`SELECT id,status,notion_page_id AS pageId,missed,missed_attempts AS attempts FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='created' AND notion_page_id IS NOT NULL
      AND status IN ('assigned','replacement') AND retired_by IS NULL AND (done=1 AND missed='marked' OR done=0 AND missed IS NULL AND run_date<? AND run_date>=?)
      ORDER BY missed_attempts,done DESC,run_date,created_ms LIMIT 1`).bind(installationId, date, since).first<Omit<MissedRow, "table">>(),
    db.prepare(`SELECT rowid AS id,'assigned' AS status,notion_page_id AS pageId,missed,missed_attempts AS attempts FROM chores_log_rows WHERE installation_id=? AND notion_state='created' AND notion_page_id IS NOT NULL
      AND (done=1 AND missed='marked' OR done=0 AND missed IS NULL AND run_date<? AND run_date>=?)
      ORDER BY missed_attempts,done DESC,run_date,chore_name COLLATE NOCASE LIMIT 1`).bind(installationId, date, since).first<Omit<MissedRow, "table">>(),
  ]);
  const row: MissedRow | undefined = old && (!shared || old.attempts <= shared.attempts) ? { ...old, table: "chores_assignments" } : shared ? { ...shared, table: "chores_log_rows" } : undefined;
  if (!row) return "idle";
  const key = row.table === "chores_log_rows" ? "rowid" : "id";
  const restore = row.missed === "marked";
  const client = new ChoresNotion(services.notion);
  try {
    const status = restore ? row.status === "replacement" ? oldStatus(schema, "Replacement", "Assigned")! : statusValue(schema, "Assigned") : statusValue(schema, "Missed");
    await client.updateLogRow(schema, row.pageId, { [schema.log.properties.status.id]: status });
  } catch (error) {
    const known = failure(error);
    if (!known) throw error;
    const giveUp = () => db.prepare(`UPDATE ${row.table} SET missed='failed',last_error=?,updated_ms=? WHERE installation_id=? AND ${key}=?`).bind(known.code, now, installationId, row.id).run();
    const count = () => db.prepare(`UPDATE ${row.table} SET missed_attempts=missed_attempts+1,last_error=?,updated_ms=? WHERE installation_id=? AND ${key}=?`).bind(known.code, now, installationId, row.id).run();
    if (known.uncertain || /^notion_(401|403|409|429|5\d\d)$/.test(known.code) || transientCodes.includes(known.code)) {
      // Busy, unclear, or the whole connection: nothing about this row. Try again later.
      await notionError(db, connection, error, now);
    } else if (known.code === "notion_400") {
      // A row in the trash can't be edited: give it up. Otherwise (a Status option deleted in Notion, say) count it, so
      // other rows go first, and keep trying.
      const page = await client.logPage(row.pageId).catch(() => undefined) as { in_trash?: boolean; archived?: boolean } | undefined;
      await (page?.in_trash || page?.archived ? giveUp() : count());
    } else if (row.attempts + 1 >= missedTries) await giveUp();
    // Anything else is about this row (deleted, or moved out of the Chore log): counted, so other rows go first. A Chore
    // log no longer shared is noticed by the Done copy's read, which records the refusal and stops this step first.
    else await count();
    return "idle";
  }
  // What Notion now shows, whatever Done is meanwhile: the next unit writes the other way if Done changed.
  await db.prepare(`UPDATE ${row.table} SET missed=?,missed_attempts=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND ${key}=?`).bind(restore ? null : "marked", now, installationId, row.id).run();
  return "worked";
}

/** Failures that say nothing about one row: Core's own connection state and its rate limits. */
const transientCodes = ["delivery_paused", "notion_call_limit", "notion_not_configured", "notion_disabled", "notion_unreadable", "notion_unbound"];

/** Whether the Chore log's Status has this option, as Chores last verified it. */
export const hasStatus = (schema: Schema | undefined, name: string) => Boolean(schema?.log?.properties?.status?.options?.some((option) => option.name === name));

// ---------------------------------------------------------------- Catalogue and Done copies

type SyncRow = { phase: string; cursor: string | null; nextDueMs: number; startedMs: number | null; finishedMs: number | null; watermark: string | null; data: string | null };

const readSync = (db: Database, stream: "catalog" | "done") =>
  db.prepare("SELECT phase,cursor,next_due_ms AS nextDueMs,started_ms AS startedMs,finished_ms AS finishedMs,watermark,data_json AS data FROM chores_sync WHERE installation_id=? AND stream=?").bind(installationId, stream).first<SyncRow>();

/** Save a stream's sync state; with `guard`, only while that condition holds (a catalogue page: its database is still the one saved). */
const saveSync = (db: Database, stream: "catalog" | "done", values: { phase: string; cursor: string | null; nextDueMs: number; startedMs: number | null; watermark?: string | null; data?: string | null; finished?: number }, guard?: { sql: string; bindings: readonly unknown[] }) =>
  db.prepare(`INSERT INTO chores_sync(installation_id,stream,phase,cursor,next_due_ms,started_ms,watermark,data_json,finished_ms) SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard?.sql ?? "1"}
    ON CONFLICT(installation_id,stream) DO UPDATE SET phase=excluded.phase,cursor=excluded.cursor,next_due_ms=excluded.next_due_ms,started_ms=excluded.started_ms,watermark=COALESCE(excluded.watermark,chores_sync.watermark),data_json=excluded.data_json,finished_ms=COALESCE(excluded.finished_ms,chores_sync.finished_ms),last_error=NULL`)
    .bind(installationId, stream, values.phase, values.cursor, values.nextDueMs, values.startedMs, values.watermark ?? null, values.data ?? null, values.finished ?? null, ...(guard?.bindings ?? []));

const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** Days as a bit mask, bit 0 for Sunday; no recognisable day means every day (0). */
export function daysMask(names: readonly string[]): number {
  let mask = 0;
  for (const name of names) { const index = weekdays.indexOf(name.trim().slice(0, 3).toLowerCase()); if (index >= 0) mask |= 1 << index; }
  return mask;
}

/** Refresh from Notion on Settings > Chores: one full sweep of the Chores database now, up to `refreshPages` pages, so a
 * chore just added or switched Active shows at once. "unfinished" means a sweep longer than that, which the job finishes. */
export const refreshPages = 5;
export async function refreshCatalog(db: Database, services: JobServices, now: number): Promise<"read" | "unfinished" | "failed" | "not_connected"> {
  const connection = await readConnection(db);
  const schema = parseSchema(connection);
  if (!schema || connection?.rejectionCode) return "not_connected";
  for (let page = 0; page < refreshPages; page++) {
    // Forced on the first page: it starts a sweep, or carries on the job's own when one is part way through.
    if (await catalogStep(db, services, schema, connection, now, page === 0) !== "worked") return "failed";
    if ((await readSync(db, "catalog"))?.phase !== "read") return "read";
  }
  return "unfinished";
}

/**
 * One page of the Chores database into the catalogue copy. A finished sweep marks chores it no longer saw inactive. Each
 * page is written only while the saved layout still names the Chores database it was read from: verifying another one
 * empties the copy and the sweep state (connection.ts), so a page read from the old database meanwhile is dropped, and the
 * sweep starts over on the new one.
 */
async function catalogStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, now: number, force: boolean): Promise<Unit> {
  const sync = await readSync(db, "catalog");
  if (!force && sync?.phase !== "read" && (sync?.nextDueMs ?? 0) > now) return "idle";
  const started = sync?.phase === "read" ? sync.startedMs ?? now : now;
  const sameDatabase = "EXISTS (SELECT 1 FROM chores_notion WHERE installation_id=? AND json_extract(schema_json,'$.chores.dataSourceId') IS ?)";
  const source = [installationId, schema.chores.dataSourceId] as const;
  const guard = { sql: sameDatabase, bindings: source };
  try {
    const page = await new ChoresNotion(services.notion).query("chores", 100, sync?.phase === "read" ? sync.cursor ?? undefined : undefined);
    const map = schema.chores.properties;
    const chores = page.results.flatMap((result) => {
      const id = canonicalId(result?.id);
      if (!id || result?.in_trash || result?.archived) return [];
      const name = plainText(pageProperty(result, map.name)?.title).trim().slice(0, 200) || "Untitled chore";
      const area = String(pageProperty(result, map.area)?.select?.name ?? "").slice(0, 100) || null;
      const active = pageProperty(result, map.active)?.checkbox === true ? 1 : 0;
      const needed = Number(pageProperty(result, map.peopleNeeded)?.number);
      const days = ((pageProperty(result, map.days)?.multi_select ?? []) as { name?: string }[]).map((option) => String(option?.name ?? ""));
      // When the page was last edited: a change to its body means the checklist copy is read again (bodyStep).
      const edited = typeof result?.last_edited_time === "string" ? result.last_edited_time.slice(0, 40) : null;
      return [[id, name, area, active, Number.isInteger(needed) && needed >= 1 ? Math.min(needed, 20) : 1, daysMask(days), validNotionUrl(result?.url) ?? null, edited]];
    });
    // The whole page in one statement: one per chore costs a slice several milliseconds of CPU.
    const statements: Statement[] = chores.length ? [
      db.prepare(`INSERT INTO chores_catalog(installation_id,page_id,name,area,active,people_needed,days_mask,page_url,seen_ms,edited_time)
        SELECT ?,value->>0,value->>1,value->>2,value->>3,value->>4,value->>5,value->>6,?,value->>7 FROM json_each(?) WHERE ${sameDatabase}
        ON CONFLICT(installation_id,page_id) DO UPDATE SET name=excluded.name,area=excluded.area,active=excluded.active,people_needed=excluded.people_needed,days_mask=excluded.days_mask,page_url=excluded.page_url,seen_ms=excluded.seen_ms,edited_time=excluded.edited_time`)
        .bind(installationId, now, JSON.stringify(chores), ...source),
    ] : [];
    if (page.next) statements.push(saveSync(db, "catalog", { phase: "read", cursor: page.next, nextDueMs: 0, startedMs: started }, guard));
    else statements.push(
      db.prepare(`UPDATE chores_catalog SET active=0 WHERE installation_id=? AND seen_ms<? AND ${sameDatabase}`).bind(installationId, started, ...source),
      saveSync(db, "catalog", { phase: "idle", cursor: null, nextDueMs: now + catalogEvery, startedMs: null, finished: now }, guard),
    );
    await db.batch(statements);
  } catch (error) {
    await notionError(db, connection, error, now);
    // A failed sweep counts as tried, so a due pass goes ahead with the copy it has; the sweep starts over in 15 minutes.
    // Not recorded once another Chores database is saved: the new one's sweep hasn't been tried.
    await db.batch([
      saveSync(db, "catalog", { phase: "idle", cursor: null, nextDueMs: now + 15 * minute, startedMs: null, finished: now }, guard),
      db.prepare(`UPDATE chores_sync SET last_error=? WHERE installation_id=? AND stream='catalog' AND ${sameDatabase}`).bind(failure(error)?.code ?? "error", installationId, ...source),
    ]);
    return "idle";
  }
  return "worked";
}

/** A chore's checklist copy that failed to read is tried again after this long. */
const bodyRetryMs = 3 * 60 * minute;

/**
 * One chore page's body into the catalogue copy, the checklist new Chore log rows start with (SDK 1.15.0): an active chore
 * whose page was edited since its copy was read, one per unit. On an older Core, which can't read a body, nothing happens
 * and rows are made without one. A read that fails leaves the old copy and is tried again later; it never stops anything.
 */
async function bodyStep(db: Database, services: JobServices, now: number): Promise<Unit> {
  const client = new ChoresNotion(services.notion);
  if (!client.canReadBodies) return "idle";
  const chore = await db.prepare(`SELECT page_id AS id,edited_time AS edited FROM chores_catalog WHERE installation_id=? AND active=1 AND edited_time IS NOT NULL
    AND (body_edited_time IS NULL OR body_edited_time<>edited_time) AND COALESCE(body_checked_ms,0)<? ORDER BY name COLLATE NOCASE,page_id LIMIT 1`).bind(installationId, now - bodyRetryMs).first<{ id: string; edited: string }>();
  if (!chore) return "idle";
  try {
    const blocks = copyBlocks(await client.choreBody(chore.id));
    await db.prepare("UPDATE chores_catalog SET body_json=?,body_edited_time=?,body_checked_ms=NULL WHERE installation_id=? AND page_id=?").bind(JSON.stringify(blocks), chore.edited, installationId, chore.id).run();
    return "worked";
  } catch (error) {
    const known = failure(error);
    if (!known) throw error;
    // Busy or Core's connection state: try again on a later run. Anything else is about this page: wait a while.
    if (known.code === "notion_429" || known.uncertain || transientCodes.includes(known.code)) return "idle";
    await db.prepare("UPDATE chores_catalog SET body_checked_ms=? WHERE installation_id=? AND page_id=?").bind(now, installationId, chore.id).run();
    return "idle";
  }
}

/**
 * One page of Chore log rows edited since the last sweep, copying Done onto what it belongs to: an old-layout row's one
 * holder, or a shared row and everyone holding its chore now (one Done box covers them all). Only rows whose Done changed
 * are written, a page at a time: the newest edits come back in every sweep until they have settled (doneSettled).
 */
async function doneStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  const [sync, any] = await Promise.all([
    readSync(db, "done"),
    db.prepare(`SELECT 1 AS present WHERE EXISTS (SELECT 1 FROM chores_assignments WHERE installation_id=?1 AND dry_run=0 AND notion_page_id IS NOT NULL AND run_date>=?2)
      OR EXISTS (SELECT 1 FROM chores_log_rows WHERE installation_id=?1 AND notion_page_id IS NOT NULL AND run_date>=?2)`).bind(installationId, addDays(date, -30)).first(),
  ]);
  if (!any || sync?.phase !== "read" && (sync?.nextDueMs ?? 0) > now) return "idle";
  const from = sync?.watermark ?? new Date(Date.parse(`${addDays(date, -30)}T00:00:00Z`)).toISOString();
  const seen = sync?.phase === "read" ? sync.data ?? from : from;
  try {
    const page = await new ChoresNotion(services.notion).query("log", 50, sync?.phase === "read" ? sync.cursor ?? undefined : undefined, { timestamp: "last_edited_time", last_edited_time: { on_or_after: from } });
    let latest = seen;
    const ticked: string[] = [], unticked: string[] = [];
    for (const result of page.results) {
      const id = canonicalId(result?.id);
      if (!id) continue;
      if (typeof result?.last_edited_time === "string" && result.last_edited_time > latest) latest = result.last_edited_time;
      (pageProperty(result, schema.log.properties.done)?.checkbox === true ? ticked : unticked).push(id);
    }
    const statements: Statement[] = [[0, unticked] as const, [1, ticked] as const].flatMap(([done, pages]) => pages.length ? [
      db.prepare(`UPDATE chores_assignments SET done=?1,done_synced_ms=?2 WHERE installation_id=?3 AND dry_run=0 AND done<>?1 AND (notion_page_id IN (SELECT value FROM json_each(?4)) OR status IN ('assigned','replacement')
        AND EXISTS (SELECT 1 FROM chores_log_rows l WHERE l.installation_id=chores_assignments.installation_id AND l.run_date=chores_assignments.run_date AND l.chore_page_id=chores_assignments.chore_page_id AND l.notion_page_id IN (SELECT value FROM json_each(?4))))`).bind(done, now, installationId, JSON.stringify(pages)),
      db.prepare("UPDATE chores_log_rows SET done=?1,done_synced_ms=?2 WHERE installation_id=?3 AND done<>?1 AND notion_page_id IN (SELECT value FROM json_each(?4))").bind(done, now, installationId, JSON.stringify(pages)),
    ] : []);
    // Notion gives edit times to the minute. The next sweep starts a minute before the newest edit seen, so an edit made
    // during this sweep is not missed; once that edit is old enough, just after it, so the same rows stop coming back.
    const settled = page.results.length > 0 && (sync?.phase === "read" ? sync.startedMs ?? now : now) - Date.parse(latest) >= doneSettled;
    const watermark = new Date(Math.max(Date.parse(latest) + (settled ? minute : -minute), Date.parse(from))).toISOString();
    statements.push(page.next
      ? saveSync(db, "done", { phase: "read", cursor: page.next, nextDueMs: 0, startedMs: sync?.startedMs ?? now, data: latest })
      : saveSync(db, "done", { phase: "idle", cursor: null, nextDueMs: now + doneEvery, startedMs: null, watermark, finished: now }));
    await db.batch(statements);
  } catch (error) {
    await notionError(db, connection, error, now);
    await saveSync(db, "done", { phase: "idle", cursor: null, nextDueMs: now + doneEvery, startedMs: null }).run();
    return "idle";
  }
  return "worked";
}
