// Chores at the kiosk (module SDK 1.13.0): Core calls these during a live kiosk scan, with a short time limit, and lets the
// scan through on any error. They read only Chores' own tables, never Notion: two reads, plus one batch when the gate acts.
// Contract: plans/CHORES-KIOSK-CONTRACT.md.
import type { KioskCheckOutDecision, KioskScanContext, KioskScanNotice } from "@lancerlogin/module-sdk/api";
import { installationId, type Database } from "./http.ts";

/** Done is copied from Notion every 5 minutes; a copy older than this doesn't decide anything, so the gate lets members out. */
export const staleDoneMs = 15 * 60_000;

type KioskSettings = { enabled: number; dryRun: number; kioskNotice: number; gateMode: string };
type Holding = { id: string; choreName: string; area: string | null; done: number; released: number; doneSyncedMs: number | null; logRow: number };

const settingsFor = (db: Database) =>
  db.prepare("SELECT enabled,dry_run AS dryRun,kiosk_notice AS kioskNotice,gate_mode AS gateMode FROM chores_settings WHERE installation_id=?").bind(installationId).first<KioskSettings>();

/** The member's live chore today with its Done copy, whether they were released today, and when Done was last copied. */
const holdingFor = (db: Database, date: string, memberId: string) =>
  db.prepare(`SELECT a.id,a.chore_name AS choreName,c.area,a.done,a.notion_page_id IS NOT NULL AS logRow,
      EXISTS(SELECT 1 FROM chores_gate_events g WHERE g.installation_id=a.installation_id AND g.run_date=a.run_date AND g.member_id=a.member_id AND g.kind='released') AS released,
      (SELECT finished_ms FROM chores_sync s WHERE s.installation_id=a.installation_id AND s.stream='done') AS doneSyncedMs
    FROM chores_assignments a LEFT JOIN chores_catalog c ON c.installation_id=a.installation_id AND c.page_id=a.chore_page_id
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
  // One row per member, day and kind: a repeat scan doesn't add another. Done is due to be copied again now: Core wakes the
  // job after a warn or block, so a member who has just ticked Done gets out on their next scan, about a minute later.
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO chores_gate_events(installation_id,id,run_date,member_id,assignment_id,kind,actor_user_id,created_ms) VALUES (?,?,?,?,?,?,NULL,?)")
      .bind(installationId, crypto.randomUUID(), context.localDate, context.memberId, holding.id, block ? "blocked" : "warned", now),
    db.prepare("UPDATE chores_sync SET next_due_ms=0 WHERE installation_id=? AND stream='done' AND phase='idle'").bind(installationId),
  ]);
  // The chore name is what gets shortened, so the instruction after it always fits the 80-character line.
  return block
    ? { outcome: "block", notice: { title: "Finish your chore first", lines: [`${clip(holding.choreName, 24)}: tick it Done in Notion, or ask a coach to release you.`, "Just ticked it? Scan again in a minute."] } }
    : { outcome: "warn", notice: { title: "Your chore isn't marked Done", lines: [`${clip(holding.choreName, 38)}: tick it Done in Notion before you leave.`] } };
}
