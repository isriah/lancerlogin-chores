// Chores report projections. Core checks the chores.manage capability, resolves the report period (from Attendance's
// reporting start date, through the datasets' baselineModule) and passes the module-scoped database. These handlers read
// only chores_assignments; roster fields and labels come from Core through the SDK's report helpers. No Notion calls.
// Each run is three D1 queries: two for Core's roster and labels, one for the assignments in the period.
import { filterAndSortReportRows, reportMemberIncluded, reportMemberValues, reportRosterData, reportRow, type D1Database, type NormalizedReportDefinition, type ReportCell, type ReportProjectionContext, type ReportProjectionHandler } from "@lancerlogin/module-sdk/api";
import { installationId } from "./http.ts";
import { assignedDays, creditedDays, type LedgerRow } from "./ledger.ts";

type Status = LedgerRow["status"];
type Assignment = { id: string; runDate: string; choreName: string; memberId: string | null; memberName: string | null; status: Status; done: number };

/** On-screen names of the statuses. "Replacement" is the 3:30 pass (`reassign` in the schema). */
export const statusLabels: Readonly<Record<Status, string>> = Object.freeze({ assigned: "Assigned", replacement: "Replacement", reassigned: "Reassigned", unfilled: "Unfilled" });

// Real assignments only: dry-run rows are never reported. The period is by run date; no `from` means all history.
// A row a reshuffle dropped is not reported: it waits only for its Chore log page to be trashed.
const periodSql = "installation_id=? AND dry_run=0 AND retired_by IS NULL AND (? IS NULL OR run_date>=?) AND run_date<=?";
const periodBindings = (context: ReportProjectionContext) => [installationId, context.from ?? null, context.from ?? null, context.to];

async function assignments(db: D1Database, context: ReportProjectionContext) {
  const result = await db.prepare(`SELECT id,run_date AS runDate,chore_name AS choreName,member_id AS memberId,member_name AS memberName,status,done FROM chores_assignments WHERE ${periodSql} ORDER BY run_date,chore_name,slot,created_ms,id`)
    .bind(...periodBindings(context)).all<Assignment>();
  return result.results ?? [];
}

/** Ledger rows of members still on the roster, for the counts picking uses (src/ledger.ts). */
async function ledgerRows(db: D1Database, context: ReportProjectionContext): Promise<LedgerRow[]> {
  const result = await db.prepare(`SELECT member_id AS memberId,run_date AS runDate,dry_run AS dryRun,status,done FROM chores_assignments WHERE ${periodSql} AND member_id IS NOT NULL`)
    .bind(...periodBindings(context)).all<{ memberId: string; runDate: string; dryRun: number; status: Status; done: number }>();
  return (result.results ?? []).map((row) => ({ memberId: row.memberId, runDate: row.runDate, dryRun: Boolean(row.dryRun), status: row.status, done: Boolean(row.done) }));
}

const text = (value: string): ReportCell => ({ text: value, sortValue: value.toLocaleLowerCase() });
const count = (value: number): ReportCell => ({ text: String(value), sortValue: value });
const none: ReportCell = { text: "", sortValue: null, empty: true };

/**
 * One row per real assignment. The member's Core fields come from the roster while the member exists; a removed member
 * (member_id cleared) keeps the name saved with the assignment, and an unfilled slot has no member. With labels selected,
 * only rows of members who hold them today are kept.
 */
async function projectChoresAssignments(db: D1Database, definition: NormalizedReportDefinition, context: ReportProjectionContext) {
  const [data, rows] = await Promise.all([reportRosterData(db, context.today), assignments(db, context)]);
  const members = new Map(data.members.map((member) => [member.id, member]));
  return filterAndSortReportRows(definition, rows.flatMap((row) => {
    const member = row.memberId ? members.get(row.memberId) : undefined;
    const labels = member ? data.labels.get(member.id) ?? new Map<string, string>() : new Map<string, string>();
    if (definition.labelIds.length && (!member || !reportMemberIncluded({ ...definition, roster: "all" }, member, labels))) return [];
    const savedName = row.memberName?.trim() || "";
    const memberValues: Record<string, ReportCell> = member ? reportMemberValues(member, labels) : {
      "core.member.identity": none, "core.member.id": none, "core.member.email": none, "core.member.discord-id": none, "core.member.status": none, "core.member.labels": none,
      "core.member.name": savedName ? text(savedName) : none,
    };
    const values: Record<string, ReportCell> = {
      ...memberValues,
      "chores.assignment.id": { text: row.id, sortValue: row.id },
      "chores.assignment.date": { text: row.runDate, sortValue: row.runDate },
      "chores.assignment.chore": text(row.choreName),
      "chores.assignment.status": text(statusLabels[row.status] ?? row.status),
      "chores.assignment.done": text(row.done ? "Yes" : "No"),
    };
    return [reportRow(definition, row.id, row.choreName, values, member ? `/roster/${encodeURIComponent(member.memberId)}` : undefined)];
  }));
}

/** One row per roster member: days assigned (Done or not) and days Done in the period, counted as picking counts them. */
async function projectChoresMembers(db: D1Database, definition: NormalizedReportDefinition, context: ReportProjectionContext) {
  const [data, rows] = await Promise.all([reportRosterData(db, context.today), ledgerRows(db, context)]);
  const assigned = assignedDays(rows, context.from ?? null); const done = creditedDays(rows, context.from ?? null);
  return filterAndSortReportRows(definition, data.members.flatMap((member) => {
    const labels = data.labels.get(member.id) ?? new Map<string, string>();
    if (!reportMemberIncluded(definition, member, labels)) return [];
    const values: Record<string, ReportCell> = {
      ...reportMemberValues(member, labels),
      "chores.member.days-assigned": count(assigned.get(member.id) ?? 0),
      "chores.member.days-done": count(done.get(member.id) ?? 0),
    };
    return [reportRow(definition, member.id, `${member.firstName} ${member.lastName}`, values, `/roster/${encodeURIComponent(member.memberId)}`)];
  }));
}

export const choresReportHandlers: Readonly<Record<string, ReportProjectionHandler>> = Object.freeze({
  "chores.assignments": projectChoresAssignments,
  "chores.members": projectChoresMembers,
});
