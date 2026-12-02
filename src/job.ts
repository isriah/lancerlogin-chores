// chores.run, every 5 minutes: plan the day's passes when they are due, then deliver them. Each scheduler slice does one
// unit of work so it fits the Workers Free plan (about 8 D1 queries and one provider request): plan a pass, send one
// Discord message, make one Notion request, or read one page of the Chores database or the Done sync. With scheduler
// steps the job resolves { more: true } while work is left; on the cron fallback it does a few units in one run.
//
// Order: plan, Discord (the ping only needs links to the chore pages, so it is on time even when Notion is slow), Notion
// writes, then the catalogue refresh and the Done sync. An unclear Discord send or Notion create is never repeated
// blindly: a Discord send waits for an Admin's Retry, and a Notion create is resolved by reading that day's Chore log.
import { listActiveRosterWithLabels, listNotionPeopleAccounts, meetingsOnLocalDate, type D1Database } from "@lancerlogin/module-sdk/api";
import { readSettings, type Settings } from "./admin.ts";
import { parseSchema, readConnection, recordRefusal, type ConnectionRow } from "./connection.ts";
import { assignmentPost, replacementReply, sendMessage, updatedTitle, type DiscordService, type PostLine } from "./discord.ts";
import { installationId, type Database, type Statement } from "./http.ts";
import { AppError, ChoresNotion, canonicalId, pageProperty, plainText, statusValue, validNotionUrl, type Schema } from "./notion.ts";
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
const deliveryDays = 7;
const cronUnits = 6;

const addDays = (date: string, days: number) => { const at = new Date(`${date}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10); };
/** A Chore log row's title: chore, slot and date. No name: the Person property says who, and only for matched members. */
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
  if (!settings.enabled) return notionOk ? catalogStep(db, services, schema!, connection, now, false) : "idle";
  const date = localDate(now, zone);

  // 1. The day's passes, when due. When the catalogue is empty or stale, one sweep of it runs first (finished or failed),
  // then the pass goes ahead with what is there, so an empty Chores database or a Notion outage can't hold the pass up.
  const time = localTime(now, zone);
  // Meeting mode reads today's required meetings for their start; fixed mode needs no read.
  const meetings = settings.scheduleMode === "meeting" ? await meetingsOnLocalDate(db as unknown as D1Database, installationId, date, { requiredOnly: true }) : undefined;
  const times = passTimes(settings, meetings, zone);
  const plan = times ? await duePass(db, settings, times, date, time) : undefined;
  if (plan) {
    const stale = !catalog?.count || (catalog.oldest ?? 0) < now - catalogStale;
    if (plan === "assign" && stale && notionOk) {
      const dueMs = now - (toMinutes(time) - toMinutes(times!.assign) + 1) * minute;
      const sync = await readSync(db, "catalog");
      const tried = sync?.phase !== "read" && (sync?.finishedMs ?? 0) >= dueMs;
      if (!tried) return catalogStep(db, services, schema!, connection, now, true);
    }
    const day = await loadDay(db, now, date);
    const result = plan === "assign" ? await assignPass(db, day, "schedule", null, now) : await replacementPass(db, day, "schedule", null, now);
    if (!result.ok && (result.code === "no_meeting" || result.code === "no_chores" || result.code === "not_assigned")) await skipPass(db, date, plan, settings.dryRun, result.code, now);
    if (result.ok || result.code !== "attendance_unavailable") return "worked";
  }

  // 2. Discord. 3. Notion writes. 4. The catalogue and Done copies.
  if (await discordStep(db, services, settings, date, now) === "worked") return "worked";
  if (!notionOk) return "idle";
  if (await notionStep(db, services, schema!, connection, date, now) === "worked") return "worked";
  if (await catalogStep(db, services, schema!, connection, now, false) === "worked") return "worked";
  // Missed last, so marking a backlog never holds the Done copy up.
  if (await doneStep(db, services, schema!, connection, date, now) === "worked") return "worked";
  return missedStep(db, services, schema!, connection, date, now);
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

async function people(db: Database, date: string) {
  const roster = await listActiveRosterWithLabels(db as unknown as D1Database, installationId, date);
  return new Map(roster.map((member) => [member.id, member.discordUserId ?? null]));
}

/** The assignment post as it was planned: the rows the assignment pass created, with their links. */
async function assignmentMessage(db: Database, date: string, createdMs: number) {
  const [rows, catalog, discordIds] = await Promise.all([
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,created_ms AS createdMs,updated_ms AS updatedMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND created_ms=? ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot").bind(installationId, date, createdMs).all<PostRow>(),
    db.prepare("SELECT page_id AS id,page_url AS url FROM chores_catalog WHERE installation_id=?").bind(installationId).all<{ id: string; url: string | null }>(),
    people(db, date),
  ]);
  const urls = new Map((catalog.results ?? []).map((row) => [row.id, row.url]));
  const lines = new Map<string, PostLine & { people: { name: string; discordUserId: string | null }[]; unfilled: number }>();
  for (const row of rows.results ?? []) {
    const line = lines.get(row.choreId) ?? { choreName: row.choreName, url: urls.get(row.choreId) ?? null, people: [], unfilled: 0 };
    if (row.memberName) line.people.push({ name: row.memberName, discordUserId: row.memberId ? discordIds.get(row.memberId) ?? null : null }); else line.unfilled++;
    lines.set(row.choreId, line);
  }
  return assignmentPost(date, [...lines.values()]);
}

/** The replacement reply: replacements and new unfilled rows made by the pass, and whom they replaced. */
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

async function discordStep(db: Database, services: JobServices, settings: Settings, date: string, now: number): Promise<Unit> {
  // A replacement reply waits while its assignment post is still waiting to go out, so it can be a reply to it.
  const run = await db.prepare(`SELECT run_date AS date,pass,discord_nonce AS nonce,created_ms AS createdMs FROM chores_runs r WHERE installation_id=? AND dry_run=0 AND discord_state='pending' AND next_attempt_ms<=? AND run_date>=?
    AND NOT (pass='reassign' AND EXISTS (SELECT 1 FROM chores_runs a WHERE a.installation_id=r.installation_id AND a.run_date=r.run_date AND a.pass='assign' AND a.dry_run=0 AND a.discord_state='pending')) ORDER BY run_date,pass`)
    .bind(installationId, now, addDays(date, -1)).first<{ date: string; pass: "assign" | "reassign"; nonce: string | null; createdMs: number }>();
  if (run) {
    const key = [installationId, run.date, run.pass] as const;
    if (!settings.discordChannelId) { await db.prepare("UPDATE chores_runs SET discord_state='none',updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(now, ...key).run(); return "worked"; }
    if (!await services.discord.ready()) return "idle";
    // Claimed as uncertain before sending: if the Worker stops after Discord took the message, it is never sent again on
    // its own. Only a clear answer moves it on: sent, failed, or back to pending after a rate limit.
    const claimed = await db.prepare("UPDATE chores_runs SET discord_state='uncertain',attempts=attempts+1,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0 AND discord_state='pending'").bind(now, ...key).run();
    if (claimed.meta?.changes !== 1) return "idle";
    const message = run.pass === "assign" ? await assignmentMessage(db, run.date, run.createdMs) : await replacementMessage(db, run.date, run.createdMs);
    if (!message) { await db.prepare("UPDATE chores_runs SET discord_state='none',lease_until_ms=0,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(now, ...key).run(); return "worked"; }
    const replyTo = run.pass === "reassign" ? (await db.prepare("SELECT discord_message_id AS id FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(installationId, run.date).first<{ id: string | null }>())?.id ?? undefined : undefined;
    try {
      const id = await sendMessage(services.discord, settings.discordChannelId, message, run.nonce ?? crypto.randomUUID().slice(0, 25), replyTo);
      await db.prepare("UPDATE chores_runs SET discord_state='sent',discord_message_id=?,lease_until_ms=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(id, Date.now(), ...key).run();
    } catch (error) {
      const outcome = sendOutcome(services.discord, error, now);
      await db.prepare("UPDATE chores_runs SET discord_state=?,next_attempt_ms=?,lease_until_ms=0,last_error=?,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0").bind(outcome.state, outcome.next, outcome.code, now, ...key).run();
      if (outcome.state === "pending") return "idle";
    }
    return "worked";
  }

  // A reassignment an Operator made by hand: a reply naming the change. Claimed before sending; never resent.
  const manual = await db.prepare("SELECT id,detail_json AS detail FROM chores_events WHERE installation_id=? AND kind='reassign.slot.discord_pending' AND COALESCE(json_extract(detail_json,'$.notBefore'),0)<=? ORDER BY created_ms LIMIT 1").bind(installationId, now).first<{ id: string; detail: string | null }>();
  if (!manual) return listStep(db, services, settings, now);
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

/**
 * An updated list an Operator asked for: today's chores as they stand, as a reply to the assignment post. It waits while
 * that day's post, replacement reply or a hand reassignment's reply is still to go out, so it knows who those pinged.
 * Claimed before sending, with the time, so a send Discord doesn't confirm still counts as having pinged; never resent.
 */
async function listStep(db: Database, services: JobServices, settings: Settings, now: number): Promise<Unit> {
  // A send claimed and never finished (the Worker stopped) is unclear after a while: never resent, and it stops blocking.
  const stuck = await db.prepare("UPDATE chores_events SET kind='list.discord_uncertain' WHERE installation_id=? AND kind=? AND COALESCE(json_extract(detail_json,'$.sentMs'),0)<?").bind(installationId, listSending, now - 10 * minute).run();
  if (stuck.meta?.changes) return "worked";
  const list = await db.prepare(`SELECT id,run_date AS date FROM chores_events e WHERE installation_id=? AND kind=? AND COALESCE(json_extract(detail_json,'$.notBefore'),0)<=?
    AND NOT EXISTS (SELECT 1 FROM chores_runs r WHERE r.installation_id=e.installation_id AND r.run_date=e.run_date AND r.dry_run=0 AND r.discord_state='pending')
    AND NOT EXISTS (SELECT 1 FROM chores_events s WHERE s.installation_id=e.installation_id AND s.kind IN ('reassign.slot.discord_pending','reassign.slot.discord_sending') AND json_extract(s.detail_json,'$.date')=e.run_date)
    ORDER BY created_ms LIMIT 1`).bind(installationId, listPending, now).first<{ id: string; date: string }>();
  if (!list) return "idle";
  if (!settings.discordChannelId) { await markEvent(db, list.id, "list.discord_skipped"); return "worked"; }
  if (!await services.discord.ready()) return "idle";
  const claimed = await db.prepare("UPDATE chores_events SET kind=?,detail_json=json_set(COALESCE(detail_json,'{}'),'$.sentMs',?) WHERE installation_id=? AND id=? AND kind=?").bind(listSending, now, installationId, list.id, listPending).run();
  if (claimed.meta?.changes !== 1) return "idle";
  // Reading fails before anything is sent: put the list back to wait for the next run.
  const reads = Promise.all([
    db.prepare("SELECT pass,created_ms AS createdMs,discord_state AS discordState,discord_message_id AS messageId FROM chores_runs WHERE installation_id=? AND run_date=? AND dry_run=0").bind(installationId, list.date).all<ListRun & { messageId: string | null }>(),
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,created_ms AS createdMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot").bind(installationId, list.date).all<ListRow & { choreName: string; memberName: string | null }>(),
    mentionEvents(db, list.date),
    db.prepare("SELECT page_id AS id,page_url AS url FROM chores_catalog WHERE installation_id=?").bind(installationId).all<{ id: string; url: string | null }>(),
    people(db, list.date),
  ]);
  let read: Awaited<typeof reads>;
  try { read = await reads; }
  catch (error) { await db.prepare("UPDATE chores_events SET kind=?,detail_json=json_remove(detail_json,'$.sentMs') WHERE installation_id=? AND id=? AND kind=?").bind(listPending, installationId, list.id, listSending).run(); throw error; }
  const [runs, rows, events, catalog, discordIds] = read;
  const all = rows.results ?? [];
  // The newest row this list shows: rows made after it (a reshuffle committing meanwhile) are left for the next list.
  const coveredMs = Math.max(0, ...all.map((row) => row.createdMs));
  await db.prepare("UPDATE chores_events SET detail_json=json_set(detail_json,'$.coveredMs',?) WHERE installation_id=? AND id=?").bind(coveredMs, installationId, list.id).run();
  const live = all.filter((row) => row.status !== "reassigned");
  const assign = (runs.results ?? []).find((run) => run.pass === "assign");
  if (!live.length || !assign?.messageId) { await markEvent(db, list.id, "list.discord_skipped"); return "worked"; }
  const announced = announcedRows(runs.results ?? [], all, events.results ?? []);
  const urls = new Map((catalog.results ?? []).map((row) => [row.id, row.url]));
  const lines = new Map<string, PostLine & { people: { name: string; discordUserId: string | null }[]; unfilled: number }>();
  for (const row of live) {
    const line = lines.get(row.choreId) ?? { choreName: row.choreName, url: urls.get(row.choreId) ?? null, people: [], unfilled: 0 };
    if (row.memberName) line.people.push({ name: row.memberName, discordUserId: row.memberId && !announced.has(row.id) ? discordIds.get(row.memberId) ?? null : null }); else line.unfilled++;
    lines.set(row.choreId, line);
  }
  try {
    await sendMessage(services.discord, settings.discordChannelId, assignmentPost(list.date, [...lines.values()], updatedTitle(list.date)), list.id.replaceAll("-", "").slice(0, 25), assign.messageId);
    await markEvent(db, list.id, "list.discord_sent");
  } catch (error) {
    const outcome = sendOutcome(services.discord, error, now);
    if (outcome.state === "pending") await db.prepare("UPDATE chores_events SET kind=?,detail_json=json_remove(json_set(COALESCE(detail_json,'{}'),'$.notBefore',?),'$.sentMs') WHERE installation_id=? AND id=?").bind(listPending, outcome.next, installationId, list.id).run();
    else await markEvent(db, list.id, `list.discord_${outcome.state}`);
    return outcome.state === "pending" ? "idle" : "worked";
  }
  return "worked";
}

async function markEvent(db: Database, id: string, kind: string, from?: string): Promise<boolean> {
  const result = await db.prepare(`UPDATE chores_events SET kind=? WHERE installation_id=? AND id=?${from ? " AND kind=?" : ""}`).bind(...[kind, installationId, id, ...(from ? [from] : [])]).run();
  return result.meta?.changes === 1;
}

// ---------------------------------------------------------------- Notion

type LogRow = { id: string; date: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: string; notionState: string; notionPageId: string | null; retiredBy?: string | null };

const failure = (error: unknown) => error instanceof AppError ? error : undefined;
const refused = (code: string) => code === "notion_401" || code === "notion_403" || code === "notion_404";

/** Record what a failed Notion call means and whether the job should stop trying for now. */
async function notionError(db: Database, connection: ConnectionRow | null, error: unknown, now: number, row?: { id: string; create: boolean }): Promise<void> {
  const known = failure(error);
  if (!known) throw error;
  if (refused(known.code)) { await recordRefusal(db, connection, known.code, now); return; }
  if (known.code === "notion_429" || known.code === "delivery_paused" || known.code === "notion_call_limit") return;
  if (!row) return;
  const state = row.create && known.uncertain ? "uncertain" : "failed";
  await db.prepare("UPDATE chores_assignments SET notion_state=CASE WHEN attempts>=4 OR ?='uncertain' THEN ? ELSE notion_state END,attempts=attempts+1,last_error=?,updated_ms=? WHERE installation_id=? AND id=?")
    .bind(state, state, known.code, now, installationId, row.id).run();
}

/** A Chore log row's properties for one holder. Person is set only for a member matched to a Notion account. */
function logProperties(schema: Schema, row: LogRow, notionUserId: string | undefined) {
  const map = schema.log.properties;
  return {
    [map.name.id]: { title: [{ type: "text", text: { content: title(row.choreName, row.slot, row.date) } }] },
    [map.date.id]: { date: { start: row.date } },
    [map.chore.id]: { relation: [{ id: row.choreId }] },
    ...(notionUserId ? { [map.person.id]: { people: [{ object: "user", id: notionUserId }] } } : {}),
    [map.status.id]: statusValue(schema, row.status === "replacement" ? "Replacement" : "Assigned"),
    [map.assignedBy.id]: { rich_text: [{ type: "text", text: { content: "LancerLogin Chores" } }] },
  };
}

/**
 * Read a day's Chore log rows and adopt any that belong to a holder still waiting for its row: same title and same Chore.
 * Run before the first create of a pass and for every uncertain create, so a row Notion made but did not confirm is never
 * made twice. Older holders adopt first, so a holder retired while its create was unclear keeps its own row (and gets its
 * Status update queued) instead of the replacement in the same slot taking it.
 */
async function reconcile(db: Database, client: ChoresNotion, schema: Schema, date: string, now: number): Promise<void> {
  const page = await client.query("log", 100, undefined, { property: schema.log.properties.date.id, date: { equals: date } });
  const found = new Map<string, { id: string; chores: Set<string> }[]>();
  for (const result of page.results) {
    const name = plainText(pageProperty(result, schema.log.properties.name)?.title);
    const id = canonicalId(result?.id);
    const chores = new Set(((pageProperty(result, schema.log.properties.chore)?.relation ?? []) as { id?: string }[]).map((item) => canonicalId(item?.id)).filter((item): item is string => Boolean(item)));
    if (id && !result?.in_trash && !result?.archived) found.set(name, [...(found.get(name) ?? []), { id, chores }]);
  }
  const [waiting, adopted] = await Promise.all([
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,status,notion_state AS notionState,updated_ms AS updatedMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND notion_page_id IS NULL AND (notion_state IN ('pending','uncertain') AND status IN ('assigned','replacement') OR notion_state='uncertain' AND status='reassigned') ORDER BY created_ms,id")
      .bind(installationId, date).all<{ id: string; choreId: string; choreName: string; slot: number; status: string; notionState: string; updatedMs: number }>(),
    db.prepare("SELECT notion_page_id AS pageId FROM chores_assignments WHERE installation_id=? AND run_date=? AND notion_page_id IS NOT NULL").bind(installationId, date).all<{ pageId: string }>(),
  ]);
  const taken = new Set((adopted.results ?? []).map((row) => canonicalId(row.pageId)));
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
  if (statements.length) await db.batch(statements);
}

/** An unclear create is read back only after this long, so a row Notion is still making shows up first. */
const settleMs = minute;

async function notionStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  const since = addDays(date, -deliveryDays);
  const client = new ChoresNotion(services.notion);
  const [planned, uncertain, work] = await Promise.all([
    db.prepare("SELECT run_date AS date,pass FROM chores_runs WHERE installation_id=? AND dry_run=0 AND status='planned' AND run_date>=? ORDER BY run_date,pass").bind(installationId, since).first<{ date: string; pass: string }>(),
    db.prepare("SELECT run_date AS date,MAX(updated_ms) AS latest FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='uncertain' AND run_date>=? GROUP BY run_date ORDER BY run_date LIMIT 1").bind(installationId, since).first<{ date: string; latest: number }>(),
    db.prepare("SELECT id,run_date AS date,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,notion_state AS notionState,notion_page_id AS notionPageId,retired_by AS retiredBy FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='pending' AND run_date>=? AND attempts<5 ORDER BY run_date,CASE status WHEN 'reassigned' THEN 1 ELSE 0 END,chore_name COLLATE NOCASE,slot LIMIT 1").bind(installationId, since).first<LogRow>(),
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
  if (uncertain) {
    if (uncertain.latest > now - settleMs) return "idle";
    return await read(uncertain.date) ? "worked" : "idle";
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
        } else if (work.notionPageId) await client.updateLogRow(schema, work.notionPageId, { [schema.log.properties.status.id]: statusValue(schema, "Reassigned (not checked in)") });
      }
      catch (error) { await notionError(db, connection, error, now, { id: work.id, create: false }); return "idle"; }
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
      await notionError(db, connection, error, now, { id: work.id, create: true });
      return "idle";
    }
  }
  // Nothing left to write: passes that were delivering are done.
  const finished = await db.prepare("UPDATE chores_runs SET status='done',updated_ms=? WHERE installation_id=? AND dry_run=0 AND status='delivering' AND NOT EXISTS (SELECT 1 FROM chores_assignments a WHERE a.installation_id=chores_runs.installation_id AND a.run_date=chores_runs.run_date AND a.dry_run=0 AND a.notion_state IN ('pending','uncertain'))").bind(now, installationId).run();
  return finished.meta?.changes ? "worked" : "idle";
}

// ---------------------------------------------------------------- Missed

/** How far back past days are marked Missed: the same 30 days the Done copy reads, so a late tick is always seen. */
const missedDays = 30;

/** A row Notion keeps refusing is given up after this many tries, each in a later run. */
const missedTries = 3;

/**
 * One Status update per unit: a past day's chore whose Done is still empty says Missed in the Chore log, and a Missed row
 * ticked Done since says Assigned or Replacement again. `missed` records what was last written ('marked' for Missed), or
 * that the row is gone ('failed', never tried again). Writing the same Status twice is harmless, so a Worker that stops
 * between the write and the record just writes it again. Nothing happens until the Chore log's Status has a Missed option.
 * Any failure ends the run's Missed work, so the rest of the job goes on and a whole-database problem fails no rows.
 */
async function missedStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  if (!hasStatus(schema, "Missed")) return "idle";
  const row = await db.prepare(`SELECT id,status,notion_page_id AS pageId,missed,missed_attempts AS attempts FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_state='created' AND notion_page_id IS NOT NULL
    AND status IN ('assigned','replacement') AND retired_by IS NULL AND (done=1 AND missed='marked' OR done=0 AND missed IS NULL AND run_date<? AND run_date>=?)
    ORDER BY missed_attempts,done DESC,run_date,created_ms LIMIT 1`).bind(installationId, date, addDays(date, -missedDays)).first<{ id: string; status: string; pageId: string; missed: string | null; attempts: number }>();
  if (!row) return "idle";
  const restore = row.missed === "marked";
  const client = new ChoresNotion(services.notion);
  try {
    await client.updateLogRow(schema, row.pageId, { [schema.log.properties.status.id]: statusValue(schema, restore ? row.status === "replacement" ? "Replacement" : "Assigned" : "Missed") });
  } catch (error) {
    const known = failure(error);
    if (!known) throw error;
    const giveUp = () => db.prepare("UPDATE chores_assignments SET missed='failed',last_error=?,updated_ms=? WHERE installation_id=? AND id=?").bind(known.code, now, installationId, row.id).run();
    const count = () => db.prepare("UPDATE chores_assignments SET missed_attempts=missed_attempts+1,last_error=?,updated_ms=? WHERE installation_id=? AND id=?").bind(known.code, now, installationId, row.id).run();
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
  await db.prepare("UPDATE chores_assignments SET missed=?,missed_attempts=0,last_error=NULL,updated_ms=? WHERE installation_id=? AND id=?").bind(restore ? null : "marked", now, installationId, row.id).run();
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

const saveSync = (db: Database, stream: "catalog" | "done", values: { phase: string; cursor: string | null; nextDueMs: number; startedMs: number | null; watermark?: string | null; data?: string | null; finished?: number }) =>
  db.prepare(`INSERT INTO chores_sync(installation_id,stream,phase,cursor,next_due_ms,started_ms,watermark,data_json,finished_ms) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(installation_id,stream) DO UPDATE SET phase=excluded.phase,cursor=excluded.cursor,next_due_ms=excluded.next_due_ms,started_ms=excluded.started_ms,watermark=COALESCE(excluded.watermark,chores_sync.watermark),data_json=excluded.data_json,finished_ms=COALESCE(excluded.finished_ms,chores_sync.finished_ms),last_error=NULL`)
    .bind(installationId, stream, values.phase, values.cursor, values.nextDueMs, values.startedMs, values.watermark ?? null, values.data ?? null, values.finished ?? null);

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

/** One page of the Chores database into the catalogue copy. A finished sweep marks chores it no longer saw inactive. */
async function catalogStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, now: number, force: boolean): Promise<Unit> {
  const sync = await readSync(db, "catalog");
  if (!force && sync?.phase !== "read" && (sync?.nextDueMs ?? 0) > now) return "idle";
  const started = sync?.phase === "read" ? sync.startedMs ?? now : now;
  try {
    const page = await new ChoresNotion(services.notion).query("chores", 100, sync?.phase === "read" ? sync.cursor ?? undefined : undefined);
    const map = schema.chores.properties;
    const statements: Statement[] = page.results.flatMap((result) => {
      const id = canonicalId(result?.id);
      if (!id || result?.in_trash || result?.archived) return [];
      const name = plainText(pageProperty(result, map.name)?.title).trim().slice(0, 200) || "Untitled chore";
      const area = String(pageProperty(result, map.area)?.select?.name ?? "").slice(0, 100) || null;
      const active = pageProperty(result, map.active)?.checkbox === true ? 1 : 0;
      const needed = Number(pageProperty(result, map.peopleNeeded)?.number);
      const days = ((pageProperty(result, map.days)?.multi_select ?? []) as { name?: string }[]).map((option) => String(option?.name ?? ""));
      return [db.prepare(`INSERT INTO chores_catalog(installation_id,page_id,name,area,active,people_needed,days_mask,page_url,seen_ms) VALUES (?,?,?,?,?,?,?,?,?)
        ON CONFLICT(installation_id,page_id) DO UPDATE SET name=excluded.name,area=excluded.area,active=excluded.active,people_needed=excluded.people_needed,days_mask=excluded.days_mask,page_url=excluded.page_url,seen_ms=excluded.seen_ms`)
        .bind(installationId, id, name, area, active, Number.isInteger(needed) && needed >= 1 ? Math.min(needed, 20) : 1, daysMask(days), validNotionUrl(result?.url) ?? null, now)];
    });
    if (page.next) statements.push(saveSync(db, "catalog", { phase: "read", cursor: page.next, nextDueMs: 0, startedMs: started }));
    else statements.push(
      db.prepare("UPDATE chores_catalog SET active=0 WHERE installation_id=? AND seen_ms<?").bind(installationId, started),
      saveSync(db, "catalog", { phase: "idle", cursor: null, nextDueMs: now + catalogEvery, startedMs: null, finished: now }),
    );
    await db.batch(statements);
  } catch (error) {
    await notionError(db, connection, error, now);
    // A failed sweep counts as tried, so a due pass goes ahead with the copy it has; the sweep starts over in 15 minutes.
    await db.batch([
      saveSync(db, "catalog", { phase: "idle", cursor: null, nextDueMs: now + 15 * minute, startedMs: null, finished: now }),
      db.prepare("UPDATE chores_sync SET last_error=? WHERE installation_id=? AND stream='catalog'").bind(failure(error)?.code ?? "error", installationId),
    ]);
    return "idle";
  }
  return "worked";
}

/** One page of Chore log rows edited since the last sweep, copying Done onto the assignments they belong to. */
async function doneStep(db: Database, services: JobServices, schema: Schema, connection: ConnectionRow | null, date: string, now: number): Promise<Unit> {
  const [sync, any] = await Promise.all([
    readSync(db, "done"),
    db.prepare("SELECT 1 AS present FROM chores_assignments WHERE installation_id=? AND dry_run=0 AND notion_page_id IS NOT NULL AND run_date>=? LIMIT 1").bind(installationId, addDays(date, -30)).first(),
  ]);
  if (!any || sync?.phase !== "read" && (sync?.nextDueMs ?? 0) > now) return "idle";
  const from = sync?.watermark ?? new Date(Date.parse(`${addDays(date, -30)}T00:00:00Z`)).toISOString();
  const seen = sync?.phase === "read" ? sync.data ?? from : from;
  try {
    const page = await new ChoresNotion(services.notion).query("log", 50, sync?.phase === "read" ? sync.cursor ?? undefined : undefined, { timestamp: "last_edited_time", last_edited_time: { on_or_after: from } });
    let latest = seen;
    const statements: Statement[] = [];
    for (const result of page.results) {
      const id = canonicalId(result?.id);
      if (!id) continue;
      if (typeof result?.last_edited_time === "string" && result.last_edited_time > latest) latest = result.last_edited_time;
      const done = pageProperty(result, schema.log.properties.done)?.checkbox === true ? 1 : 0;
      statements.push(db.prepare("UPDATE chores_assignments SET done=?,done_synced_ms=? WHERE installation_id=? AND notion_page_id=? AND dry_run=0").bind(done, now, installationId, id));
    }
    statements.push(page.next
      ? saveSync(db, "done", { phase: "read", cursor: page.next, nextDueMs: 0, startedMs: sync?.startedMs ?? now, data: latest })
      // Next sweep starts a minute before the newest edit seen, so an edit made during this sweep is not missed.
      : saveSync(db, "done", { phase: "idle", cursor: null, nextDueMs: now + doneEvery, startedMs: null, watermark: new Date(Math.max(Date.parse(latest) - minute, Date.parse(from))).toISOString(), finished: now }));
    await db.batch(statements);
  } catch (error) {
    await notionError(db, connection, error, now);
    await saveSync(db, "done", { phase: "idle", cursor: null, nextDueMs: now + doneEvery, startedMs: null }).run();
    return "idle";
  }
  return "worked";
}
