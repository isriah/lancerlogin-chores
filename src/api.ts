// Worker contribution. Settings and setup require a signed-in Admin; Today's chores also accepts Operators. Changes
// must come from the dashboard. Notion goes only through Core's `services.notion`.
import { defineApiModule, type D1Database, type ModuleRouteContext } from "@lancerlogin/module-sdk/api";
import { adminRoute } from "./admin.ts";
import { connectionStepSql, setupRoute, writeCheckStepSql, type AdminRouteContext } from "./connection.ts";
import { installationId } from "./http.ts";
import { choresJob, type JobContext } from "./job.ts";
import { kioskCheckIn, kioskCheckOut } from "./kiosk.ts";
import { normalizeBackup } from "./backup.ts";
import { choresReportHandlers } from "./reports.ts";

const step = (sql: string) => (installation: string) => ({ sql, bindings: [installation] });
const stepSql: Readonly<Record<string, string>> = { "notion-connection": connectionStepSql, "person-write-check": writeCheckStepSql };

const api = defineApiModule({
  moduleId: "chores",
  routes: {
    "/admin/chores": (context: ModuleRouteContext<unknown>) => adminRoute(context as unknown as AdminRouteContext),
    "/module-setup/chores": (context: ModuleRouteContext<unknown>) => setupRoute(context as unknown as AdminRouteContext),
  },
  privateResponseRoutes: ["/admin/chores", "/module-setup/chores"],
  // People matching is Core's job; this one picks, delivers and syncs.
  jobs: { "chores.run": (context: unknown) => choresJob(context as JobContext) },
  reports: choresReportHandlers,
  setup: {
    predicates: { "notion-connection": step(connectionStepSql), "person-write-check": step(writeCheckStepSql) },
    stepValid: async (db: D1Database, stepId: string) => Boolean(stepSql[stepId] && await db.prepare(`SELECT 1 AS present WHERE ${stepSql[stepId]}`).bind(installationId).first()),
  },
  // Append only: Core stores deletion progress by position.
  cleanup: {
    steps: [
      { kind: "delete", table: "chores_events" },
      { kind: "delete", table: "chores_sync" },
      { kind: "delete", table: "chores_assignments" },
      { kind: "delete", table: "chores_crew" },
      { kind: "delete", table: "chores_runs" },
      { kind: "delete", table: "chores_catalog" },
      { kind: "delete", table: "chores_notion" },
      { kind: "delete", table: "chores_label_rules" },
      { kind: "delete", table: "chores_settings" },
      { kind: "delete", table: "platform_module_setup_progress", where: "module_id=?", bindings: ["chores"] },
      { kind: "assignments" },
      { kind: "delete", table: "chores_gate_events" },
      { kind: "delete", table: "chores_log_rows" },
    ],
  },
  // Chores at the kiosk (SDK 1.13.0): Core calls these during live kiosk scans and lets the scan through on any error.
  kiosk: { checkIn: kioskCheckIn, checkOut: (context) => kioskCheckOut(context) },
  backup: {
    version: 5,
    tables: {
      chores_settings: ["installation_id", "enabled", "dry_run", "assign_time", "reassign_time", "period", "season_start", "discord_channel_id", "revision", "updated_ms", "schedule_mode", "assign_offset_minutes", "reassign_offset_minutes", "kiosk_notice", "gate_mode", "pair_teams"],
      chores_label_rules: ["installation_id", "label_id", "role", "updated_ms"],
    },
    normalize: normalizeBackup,
  },
});

export default api;
