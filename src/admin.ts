// /admin/chores: settings, labels and Discord channels (Admin only), and Today's chores (Admin or Operator, in today.ts).
// Core refuses these routes until setup is complete. Settings saves carry the revision the page read, so a stale page cannot
// overwrite a newer save; each settings card sends only its own fields.
import { listLabels, reportingStartDate, type D1Database } from "@lancerlogin/module-sdk/api";
import { requireAdmin, type AdminRouteContext } from "./connection.ts";
import { channelInfo, listChannels, validChannelId } from "./discord.ts";
import { audit, installationId, json, object, refuse, type Database, type Statement } from "./http.ts";
import { localDate, timeZone } from "./time.ts";
import { previewRoute } from "./preview.ts";
import { todayRoute, upcomingMeeting, weekMeetings } from "./today.ts";
import { refreshCatalog, type JobServices } from "./job.ts";

export type Period = "week" | "day";
/** When the passes run: at fixed times of day, or at offsets from the day's first required meeting. */
export type ScheduleMode = "fixed" | "meeting";
/** What the kiosk does when a member checks out before their chore is Done: let them, remind them, or refuse. */
export type GateMode = "off" | "warn" | "block";
export type Settings = {
  /** Dry-run was retired in v1.3.0 for Preview chores: migration 0006 cleared it, so it is always false. The column and
   * the dry-run rows from earlier versions stay, and every live query still filters on dry_run=0. */
  readonly enabled: boolean; readonly dryRun: false; readonly revision: number;
  readonly assignTime: string; readonly reassignTime: string; readonly period: Period;
  /** Offsets are signed minutes from the meeting's start: -30 is 30 minutes before it. */
  readonly scheduleMode: ScheduleMode; readonly assignOffsetMinutes: number; readonly reassignOffsetMinutes: number;
  /** The kiosk: show members their chore at check-in, and the check-out gate. */
  readonly kioskNotice: boolean; readonly gateMode: GateMode;
  readonly discordChannelId: string | null;
  readonly excludedLabelIds: readonly string[]; readonly teamLabelIds: readonly string[];
  /** Pair members across the team labels. Off keeps the team labels saved but ignores them. */
  readonly pairTeams: boolean;
};
export type SettingsView = Settings & {
  readonly reportingStartDate: string | null; readonly timeZone: string;
  /** The next required meeting that has not started, for the Schedule card's example. */
  readonly nextMeeting: { readonly date: string; readonly label: string; readonly title: string; readonly startsAt: string } | null;
  /** The rest of this week's meeting days, today included, for the Schedule card's preview. `null` when Attendance is unavailable. */
  readonly weekMeetings: readonly { readonly date: string; readonly title: string; readonly startsAt: string }[] | null;
  /** The last read of the Chores database from Notion: when it finished, whether it failed, and how many chores are active. */
  readonly catalog: CatalogView;
};
export type CatalogView = { readonly readMs: number | null; readonly failed: boolean; readonly activeChores: number };

export const defaultSettingsSql = "INSERT OR IGNORE INTO chores_settings(installation_id,dry_run,updated_ms) VALUES (?,0,?)";
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/;
const labelLimit = 100;
/** Offsets reach at most 12 hours either side of the meeting's start. */
export const offsetLimit = 720;

type SettingsRow = { enabled: number; dryRun: number; revision: number; assignTime: string; reassignTime: string; period: string; channel: string | null; mode: string; assignOffset: number; reassignOffset: number; kioskNotice: number; gateMode: string; pairTeams: number };

/** The saved settings and label rules, creating the default row on first read. */
export async function readSettings(db: Database, now: number): Promise<Settings> {
  const read = () => Promise.all([
    db.prepare("SELECT enabled,dry_run AS dryRun,revision,assign_time AS assignTime,reassign_time AS reassignTime,period,discord_channel_id AS channel,schedule_mode AS mode,assign_offset_minutes AS assignOffset,reassign_offset_minutes AS reassignOffset,kiosk_notice AS kioskNotice,gate_mode AS gateMode,pair_teams AS pairTeams FROM chores_settings WHERE installation_id=?").bind(installationId).first<SettingsRow>(),
    db.prepare("SELECT label_id AS labelId,role FROM chores_label_rules WHERE installation_id=? ORDER BY label_id").bind(installationId).all<{ labelId: string; role: string }>(),
  ]);
  // Read first: the job reads the settings in every slice, and the row is missing only once.
  let [row, rules] = await read();
  if (!row) { await db.prepare(defaultSettingsSql).bind(installationId, now).run(); [row, rules] = await read(); }
  const ruleRows = rules.results ?? [];
  return {
    // A dry_run still set means migration 0006 hasn't applied yet: treat that installation as off, never as live.
    enabled: row?.enabled === 1 && row?.dryRun === 0, dryRun: false, revision: Number(row?.revision ?? 0),
    assignTime: row?.assignTime ?? "15:00", reassignTime: row?.reassignTime ?? "15:30", period: row?.period === "day" ? "day" : "week",
    scheduleMode: row?.mode === "meeting" ? "meeting" : "fixed",
    assignOffsetMinutes: Number(row?.assignOffset ?? -30), reassignOffsetMinutes: Number(row?.reassignOffset ?? 30),
    kioskNotice: row?.kioskNotice !== 0, gateMode: row?.gateMode === "warn" || row?.gateMode === "block" ? row.gateMode : "off",
    discordChannelId: row?.channel ?? null,
    excludedLabelIds: ruleRows.filter((rule) => rule.role === "excluded").map((rule) => rule.labelId),
    teamLabelIds: ruleRows.filter((rule) => rule.role === "team").map((rule) => rule.labelId),
    pairTeams: row?.pairTeams !== 0,
  };
}

/** Settings with what the page shows beside them: Attendance's reporting start date and the time zone. */
export async function settingsView(db: Database, now: number): Promise<SettingsView> {
  const [settings, zone, starts] = await Promise.all([readSettings(db, now), timeZone(db), seasonStart(db)]);
  const date = localDate(now, zone);
  const [next, week, catalog] = await Promise.all([upcomingMeeting(db, now, date).catch(() => null), weekMeetings(db, date).catch(() => null), catalogView(db)]);
  return { ...settings, reportingStartDate: starts, timeZone: zone, nextMeeting: next, weekMeetings: week, catalog };
}

export async function catalogView(db: Database): Promise<CatalogView> {
  const [sync, active] = await Promise.all([
    db.prepare("SELECT finished_ms AS finishedMs,last_error AS lastError FROM chores_sync WHERE installation_id=? AND stream='catalog'").bind(installationId).first<{ finishedMs: number | null; lastError: string | null }>(),
    db.prepare("SELECT COUNT(*) AS count FROM chores_catalog WHERE installation_id=? AND active=1").bind(installationId).first<{ count: number }>(),
  ]);
  return { readMs: sync?.finishedMs ?? null, failed: Boolean(sync?.lastError), activeChores: Number(active?.count ?? 0) };
}

/** Attendance's reporting start date: where "this season" starts for fair picking and the Chores reports. */
export async function seasonStart(db: Database): Promise<string | null> {
  try { return await reportingStartDate(db as unknown as D1Database, installationId, "attendance"); } catch { return null; }
}

const labelList = (value: unknown, field: string): string[] | Response => {
  if (!Array.isArray(value) || value.length > labelLimit || value.some((item) => typeof item !== "string" || !item || item.length > 64)) return refuse(400, "validation", "Send label IDs as a list.", { field });
  if (new Set(value).size !== value.length) return refuse(400, "validation", "A label is listed twice.", { field });
  return value as string[];
};

/** PUT /settings: { revision, ...any of the settings fields }. */
async function saveSettings(context: AdminRouteContext, db: Database, actor: string, now: number): Promise<Response> {
  const input = object(await context.json(8192));
  const allowed = ["revision", "enabled", "assignTime", "reassignTime", "period", "scheduleMode", "assignOffsetMinutes", "reassignOffsetMinutes", "kioskNotice", "gateMode", "discordChannelId", "excludedLabelIds", "teamLabelIds", "pairTeams"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) return refuse(400, "validation", "Send the settings fields only.");
  if (!Number.isSafeInteger(input.revision)) return refuse(400, "validation", "Reload the page and try again.");
  for (const key of ["enabled", "kioskNotice", "pairTeams"]) if (key in input && typeof input[key] !== "boolean") return refuse(400, "validation", `Send ${key} as true or false.`, { field: key });
  for (const key of ["assignTime", "reassignTime"]) if (key in input && (typeof input[key] !== "string" || !timePattern.test(input[key] as string))) return refuse(400, "validation", "Enter a time such as 3:00 PM.", { field: key });
  if ("period" in input && input.period !== "week" && input.period !== "day") return refuse(400, "validation", "Choose a crew period.", { field: "period" });
  if ("gateMode" in input && input.gateMode !== "off" && input.gateMode !== "warn" && input.gateMode !== "block") return refuse(400, "validation", "Choose what happens at check-out.", { field: "gateMode" });
  if ("scheduleMode" in input && input.scheduleMode !== "fixed" && input.scheduleMode !== "meeting") return refuse(400, "validation", "Choose when chores run.", { field: "scheduleMode" });
  for (const key of ["assignOffsetMinutes", "reassignOffsetMinutes"]) {
    const value = input[key];
    if (key in input && (!Number.isSafeInteger(value) || Math.abs(value as number) > offsetLimit)) return refuse(400, "validation", "Enter a number of minutes up to 720 (12 hours).", { field: key });
  }
  if ("discordChannelId" in input && input.discordChannelId !== null && !validChannelId(input.discordChannelId)) return refuse(400, "validation", "Choose a Discord channel.", { field: "discordChannelId" });
  const current = await readSettings(db, now);
  if (input.revision !== current.revision) return refuse(409, "stale", "These settings changed since the page loaded. Reload to see the latest and try again.");
  const next = {
    enabled: typeof input.enabled === "boolean" ? input.enabled : current.enabled,
    assignTime: typeof input.assignTime === "string" ? input.assignTime : current.assignTime,
    reassignTime: typeof input.reassignTime === "string" ? input.reassignTime : current.reassignTime,
    period: (input.period ?? current.period) as Period,
    scheduleMode: (input.scheduleMode ?? current.scheduleMode) as ScheduleMode,
    assignOffsetMinutes: typeof input.assignOffsetMinutes === "number" ? input.assignOffsetMinutes : current.assignOffsetMinutes,
    reassignOffsetMinutes: typeof input.reassignOffsetMinutes === "number" ? input.reassignOffsetMinutes : current.reassignOffsetMinutes,
    kioskNotice: typeof input.kioskNotice === "boolean" ? input.kioskNotice : current.kioskNotice,
    gateMode: (input.gateMode ?? current.gateMode) as GateMode,
    pairTeams: typeof input.pairTeams === "boolean" ? input.pairTeams : current.pairTeams,
    discordChannelId: "discordChannelId" in input ? input.discordChannelId as string | null : current.discordChannelId,
  };
  if (next.scheduleMode === "fixed" && next.reassignTime <= next.assignTime) return refuse(400, "validation", "The replacement time must be later than the assignment time.", { field: "reassignTime" });
  if (next.scheduleMode === "meeting" && next.reassignOffsetMinutes <= next.assignOffsetMinutes) return refuse(400, "validation", "Absent members must be replaced later than chores are assigned.", { field: "reassignOffsetMinutes" });

  // Label rules: a label in one list only, and only labels Core still has.
  let rules: { labelId: string; role: "excluded" | "team" }[] | undefined;
  if ("excludedLabelIds" in input || "teamLabelIds" in input) {
    const excluded = "excludedLabelIds" in input ? labelList(input.excludedLabelIds, "excludedLabelIds") : [...current.excludedLabelIds];
    if (excluded instanceof Response) return excluded;
    const team = "teamLabelIds" in input ? labelList(input.teamLabelIds, "teamLabelIds") : [...current.teamLabelIds];
    if (team instanceof Response) return team;
    if (excluded.some((id) => team.includes(id))) return refuse(400, "validation", "A label can be in one list only.", { field: "teamLabelIds" });
    const known = new Set((await listLabels(db as unknown as D1Database, installationId)).map((label) => label.id));
    const unknown = [...excluded, ...team].find((id) => !known.has(id));
    if (unknown) return refuse(400, "validation", "A chosen label no longer exists. Reload the page.", { field: excluded.includes(unknown) ? "excludedLabelIds" : "teamLabelIds" });
    rules = [...excluded.map((labelId) => ({ labelId, role: "excluded" as const })), ...team.map((labelId) => ({ labelId, role: "team" as const }))];
  }

  // A new channel must be one the bot can see and post in now.
  if (next.discordChannelId && next.discordChannelId !== current.discordChannelId) {
    try {
      if (!await context.services.discord.ready()) return refuse(503, "discord_unavailable", "Discord is not connected. Set it up in Settings > Integrations > Discord.");
      if (!await channelInfo(context.services.discord, next.discordChannelId)) return refuse(422, "discord_channel_unavailable", "LancerLogin's Discord bot can't see that channel. Give it access to the channel, or choose another.", { field: "discordChannelId" });
    } catch {
      return refuse(503, "discord_unavailable", "Discord didn't answer. Try again in a minute.");
    }
  }

  // One transaction. The label rules change only while the revision is still the one the page read, and the revision moves
  // last, so a concurrent save makes the whole batch a no-op instead of mixing two saves.
  const stillCurrent = "(SELECT revision FROM chores_settings WHERE installation_id=?)=?";
  const statements: Statement[] = [];
  if (rules) {
    statements.push(db.prepare(`DELETE FROM chores_label_rules WHERE installation_id=? AND ${stillCurrent}`).bind(installationId, installationId, current.revision));
    for (const rule of rules) statements.push(db.prepare(`INSERT INTO chores_label_rules(installation_id,label_id,role,updated_ms) SELECT ?,?,?,? WHERE ${stillCurrent}`).bind(installationId, rule.labelId, rule.role, now, installationId, current.revision));
  }
  statements.push(db.prepare("UPDATE chores_settings SET enabled=?,dry_run=0,assign_time=?,reassign_time=?,period=?,schedule_mode=?,assign_offset_minutes=?,reassign_offset_minutes=?,kiosk_notice=?,gate_mode=?,pair_teams=?,discord_channel_id=?,revision=revision+1,updated_ms=? WHERE installation_id=? AND revision=?")
    .bind(next.enabled ? 1 : 0, next.assignTime, next.reassignTime, next.period, next.scheduleMode, next.assignOffsetMinutes, next.reassignOffsetMinutes, next.kioskNotice ? 1 : 0, next.gateMode, next.pairTeams ? 1 : 0, next.discordChannelId, now, installationId, current.revision));
  const results = await db.batch(statements);
  if (results.at(-1)?.meta?.changes !== 1) return refuse(409, "stale", "These settings changed since the page loaded. Reload to see the latest and try again.");

  const changes = [
    next.enabled !== current.enabled ? (next.enabled ? "chores.enabled" : "chores.disabled") : "",
    next.assignTime !== current.assignTime || next.reassignTime !== current.reassignTime || next.period !== current.period || next.scheduleMode !== current.scheduleMode || next.assignOffsetMinutes !== current.assignOffsetMinutes || next.reassignOffsetMinutes !== current.reassignOffsetMinutes ? "chores.schedule_changed" : "",
    next.discordChannelId !== current.discordChannelId ? "chores.discord_channel_changed" : "",
    next.kioskNotice !== current.kioskNotice || next.gateMode !== current.gateMode ? "chores.kiosk_changed" : "",
    next.pairTeams !== current.pairTeams ? (next.pairTeams ? "chores.pairing_on" : "chores.pairing_off") : "",
    rules ? "chores.label_rules_changed" : "",
  ].filter(Boolean);
  if (changes.length) await db.batch(changes.map((action) => audit(db, actor, action, now)));
  return json(await settingsView(db, now));
}

/** /admin/chores */
export async function adminRoute(context: AdminRouteContext): Promise<Response | undefined> {
  const path = context.url.pathname.slice("/admin/chores".length);
  if (path === "/today" || path.startsWith("/today/")) return todayRoute(context, path);
  const method = context.request.method;
  const db = context.db as Database; const now = Date.now();
  if (path === "/settings" && (method === "GET" || method === "PUT")) {
    const { userId } = await requireAdmin(context);
    return method === "GET" ? json(await settingsView(db, now)) : saveSettings(context, db, userId, now);
  }
  if (path === "/preview") return previewRoute(context);
  if (path === "/catalog/refresh" && method === "POST") {
    // Admin only, and a read of Notion: nothing in Notion changes and nothing is audited.
    await requireAdmin(context);
    const result = await refreshCatalog(db, context.services as unknown as JobServices, now);
    if (result === "not_connected") return refuse(409, "notion_not_ready", "Chores isn't connected to the Chores database yet. Finish Notion setup on this page first.");
    return json({ result, catalog: await catalogView(db) });
  }
  if (path === "/labels" && method === "GET") {
    await requireAdmin(context);
    return json({ labels: await listLabels(db as unknown as D1Database, installationId) });
  }
  if (path === "/discord/channels" && method === "GET") {
    await requireAdmin(context);
    try { return json(await listChannels(context.services.discord)); }
    catch { return refuse(503, "discord_unavailable", "Discord didn't answer. Try again in a minute."); }
  }
  return undefined;
}
