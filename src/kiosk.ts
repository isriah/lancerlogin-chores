// Chores at the kiosk (module SDK 1.13.0): Core calls these during a live kiosk scan, with a short time limit, and lets the
// scan through on any error. Check-in reads only Chores' own tables. Check-out reads them too, and before it reminds or
// refuses a member it reads their Chore log row from Notion (SDK 1.14.0), so a chore ticked Done a moment ago counts at
// once. Contract: plans/CHORES-KIOSK-CONTRACT.md.
import type { KioskCheckOutDecision, KioskScanContext, KioskScanNotice } from "@lancerlogin/module-sdk/api";
import { installationId, type Database } from "./http.ts";
import { pageProperty, type Schema } from "./notion.ts";
import { creditedSql } from "./run.ts";

/** Done is copied from Notion every 5 minutes; a copy older than this doesn't decide anything, so the gate lets members out. */
export const staleDoneMs = 15 * 60_000;
/** How long check-out waits for the Chore log row, inside Core's 1500 ms for the whole hook. Slower counts as unknown. */
export const liveDoneMs = 900;

type KioskSettings = { enabled: number; dryRun: number; kioskNotice: number; gateMode: string };
type Holding = { id: string; runDate: string; choreId: string; choreName: string; area: string | null; done: number; released: number; doneSyncedMs: number | null; logRow: number; pageId: string | null; shared: number; onRow: number };

const settingsFor = (db: Database) =>
  db.prepare("SELECT enabled,dry_run AS dryRun,kiosk_notice AS kioskNotice,gate_mode AS gateMode FROM chores_settings WHERE installation_id=?").bind(installationId).first<KioskSettings>();

/**
 * The member's live chore today with its Done copy, whether they were released today, and when Done was last copied. Its
 * Chore log row is the member's own on an old-layout day, or the chore's shared row, which everyone on it ticks together:
 * `onRow` says whether a tick of that row is theirs (they were on it as Notion showed it; see creditedSql).
 */
const holdingFor = (db: Database, date: string, memberId: string) =>
  db.prepare(`SELECT a.id,a.run_date AS runDate,a.chore_page_id AS choreId,a.chore_name AS choreName,c.area,a.done,
      COALESCE(a.notion_page_id,l.notion_page_id) IS NOT NULL AS logRow,COALESCE(a.notion_page_id,l.notion_page_id) AS pageId,
      a.notion_page_id IS NULL AND l.notion_page_id IS NOT NULL AS shared,
      CASE WHEN l.notion_page_id IS NULL OR ${creditedSql("a", "l")} THEN 1 ELSE 0 END AS onRow,
      EXISTS(SELECT 1 FROM chores_gate_events g WHERE g.installation_id=a.installation_id AND g.run_date=a.run_date AND g.member_id=a.member_id AND g.kind='released') AS released,
      (SELECT finished_ms FROM chores_sync s WHERE s.installation_id=a.installation_id AND s.stream='done') AS doneSyncedMs
    FROM chores_assignments a LEFT JOIN chores_catalog c ON c.installation_id=a.installation_id AND c.page_id=a.chore_page_id
    LEFT JOIN chores_log_rows l ON l.installation_id=a.installation_id AND l.run_date=a.run_date AND l.chore_page_id=a.chore_page_id AND l.notion_state='created'
    WHERE a.installation_id=? AND a.run_date=? AND a.dry_run=0 AND a.member_id=? AND a.status IN ('assigned','replacement')
    ORDER BY a.created_ms LIMIT 1`).bind(installationId, date, memberId).first<Holding>();

const live = (settings: KioskSettings | null): settings is KioskSettings => Boolean(settings && settings.enabled === 1 && settings.dryRun === 0);
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 1)}…` : text;

/** Check-in: the member's chore today, when the notice is on and Chores is live (dry-run shows nothing at the kiosk). */
export async function kioskCheckIn(context: KioskScanContext): Promise<KioskScanNotice | undefined> {
  const db = context.db as unknown as Database;
  // Read together, so Core's scoped database sends them in one round trip.
  const [settings, holding] = await Promise.all([settingsFor(db), holdingFor(db, context.localDate, context.memberId)]);
  if (!live(settings) || settings.kioskNotice !== 1 || !holding) return undefined;
  return { title: clip(`Your chore today: ${holding.choreName}`, 60), lines: holding.area ? [clip(`Area: ${holding.area}`, 80)] : [] };
}

// Core gives check-out a Notion reader from SDK 1.14.0. Chores still declares ^1.13.0, so on an older Core there is none
// and check-out decides from the Done copy alone, as before.
type Reader = { page(bindingId: string, pageId: string): Promise<unknown> };

/**
 * Whether the member's Chore log row is ticked Done in Notion now: true, false, or undefined when it can't be told in time
 * (no reader on an older Core, no saved layout, a Notion error, a trashed row, or slower than liveDoneMs).
 */
async function doneInNotion(db: Database, notion: Reader | undefined, pageId: string | null): Promise<boolean | undefined> {
  if (!notion || !pageId) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = (async () => {
    const row = await db.prepare("SELECT schema_json AS schemaJson FROM chores_notion WHERE installation_id=?").bind(installationId).first<{ schemaJson: string | null }>();
    const done = row?.schemaJson ? (JSON.parse(row.schemaJson) as Schema).log?.properties?.done : undefined;
    if (!done) return undefined;
    const page = await notion.page("log", pageId) as Record<string, any>;
    if (page?.in_trash || page?.archived) return undefined;
    const value = pageProperty(page, done)?.checkbox;
    return typeof value === "boolean" ? value : undefined;
  })();
  read.catch(() => undefined);
  try { return await Promise.race([read, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), liveDoneMs); })]); }
  catch { return undefined; }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

/**
 * Check-out: remind or refuse a member whose chore isn't Done, as the gate setting says. Anything that doesn't decide it
 * lets them out: the gate off, Chores off or in dry-run, no chore today, Done, released today, no Chore log row to tick yet
 * (still being written, or Notion refused it), or a stale Done copy.
 */
export async function kioskCheckOut(context: KioskScanContext, now = Date.now()): Promise<KioskCheckOutDecision> {
  const db = context.db as unknown as Database;
  // Read together, so Core's scoped database sends them in one round trip.
  const [settings, holding] = await Promise.all([settingsFor(db), holdingFor(db, context.localDate, context.memberId)]);
  if (!live(settings) || (settings.gateMode !== "warn" && settings.gateMode !== "block")) return { outcome: "allow" };
  if (!holding || holding.done === 1 || holding.released === 1 || holding.logRow !== 1) return { outcome: "allow" };
  if (holding.doneSyncedMs === null || holding.doneSyncedMs < now - staleDoneMs) return { outcome: "allow" };
  const block = settings.gateMode === "block";
  // Before reminding or refusing, ask Notion: a chore ticked Done a moment ago lets them out now, with a thank-you on
  // Goodbye (Core shows a check-out notice only with "warn"), and Done is copied here so the next scan needn't ask again.
  const ticked = await doneInNotion(db, (context as { notion?: Reader }).notion, holding.pageId);
  if (ticked === true) {
    // A shared row's Done is everyone's on it: copied to the row and to each member it showed when ticked (N36). A member
    // given the chore after it was ticked isn't one of them, so their chore isn't Done and the gate goes on as below.
    await (holding.shared === 1
      ? db.batch([
        db.prepare("UPDATE chores_log_rows SET done=1,done_synced_ms=? WHERE installation_id=? AND run_date=? AND chore_page_id=?").bind(now, installationId, holding.runDate, holding.choreId),
        db.prepare(`UPDATE chores_assignments SET done=1,done_synced_ms=? WHERE installation_id=? AND run_date=? AND chore_page_id=? AND dry_run=0
          AND EXISTS (SELECT 1 FROM chores_log_rows l WHERE l.installation_id=chores_assignments.installation_id AND l.run_date=chores_assignments.run_date AND l.chore_page_id=chores_assignments.chore_page_id AND ${creditedSql("chores_assignments", "l")})`).bind(now, installationId, holding.runDate, holding.choreId),
      ])
      : db.prepare("UPDATE chores_assignments SET done=1,done_synced_ms=? WHERE installation_id=? AND id=? AND dry_run=0").bind(now, installationId, holding.id).run());
    if (holding.onRow === 1) return { outcome: "warn", notice: { title: "Chore done, thanks!", lines: [`${clip(holding.choreName, 66)} is ticked Done.`] } };
  }
  // One row per member, day and kind: a repeat scan doesn't add another. Done is due to be copied again now: Core wakes the
  // job after a warn or block, so Done is fresh even when Notion couldn't be asked in time.
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO chores_gate_events(installation_id,id,run_date,member_id,assignment_id,kind,actor_user_id,created_ms) VALUES (?,?,?,?,?,?,NULL,?)")
      .bind(installationId, crypto.randomUUID(), context.localDate, context.memberId, holding.id, block ? "blocked" : "warned", now),
    db.prepare("UPDATE chores_sync SET next_due_ms=0 WHERE installation_id=? AND stream='done' AND phase='idle'").bind(installationId),
  ]);
  // The chore on its own line, which the kiosk shows as the notice's heading, then what to do.
  return block
    ? { outcome: "block", notice: { title: "Finish your chore first", lines: [clip(holding.choreName, 80), "Tick it Done in Notion, or ask a coach to release you. Then scan again."] } }
    : { outcome: "warn", notice: { title: "Your chore isn't marked Done", lines: [clip(holding.choreName, 80), "Tick it Done in Notion before you leave."] } };
}
