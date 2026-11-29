// Report datasets chores.assignments and chores.members (src/reports.ts) against the real migrations, with synthetic data.
// The shared SDK stub has no report helpers, so this file points "@lancerlogin/module-sdk/api" at its own minimal stand-ins:
// reportRosterData reads the stand-in members table (labels come from `memberLabels` below instead of Core's label history),
// reportMemberValues and reportMemberIncluded copy Core's, and reportRow and filterAndSortReportRows only key cells by column
// and sort. Core's formatting and column filters are Core's own and are not tested here.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createTestDatabase, type TestDatabase } from "./helpers/d1.ts";
import { assignedDays, creditedDays, type LedgerRow } from "../src/ledger.ts";
import manifest from "../src/manifest.ts";

type Cell = { text: string; sortValue: string | number | null; empty?: boolean };
type Member = { id: string; memberId: string; firstName: string; lastName: string; email: string | null; discordUserId: string | null; active: number };
type Definition = { roster: "active" | "all"; labelIds: string[]; labelMatch: "any" | "all"; columns: { key: string }[]; sort: { column: { key: string }; direction: "asc" | "desc" } };
type Row = { id: string; label: string; href?: string; cells: Record<string, Cell> };

const memberLabels = new Map<string, Map<string, string>>();
const reportSdk = {
  async reportRosterData(db: TestDatabase, _today: string) {
    const result = await db.prepare("SELECT id, external_id AS memberId, first_name AS firstName, last_name AS lastName, email, discord_user_id AS discordUserId, active FROM members WHERE installation_id = 'primary' ORDER BY last_name COLLATE NOCASE, first_name COLLATE NOCASE, external_id").all<Member>();
    return { members: result.results, labels: new Map(memberLabels) };
  },
  reportMemberValues(member: Member, labels: Map<string, string>): Record<string, Cell> {
    const labelText = [...labels.values()].sort().join("; ") || "None";
    return {
      "core.member.identity": { text: member.id, sortValue: member.id },
      "core.member.name": { text: `${member.firstName} ${member.lastName}`, sortValue: `${member.lastName}\u0000${member.firstName}\u0000${member.memberId}` },
      "core.member.id": { text: member.memberId, sortValue: member.memberId },
      "core.member.email": { text: member.email ?? "", sortValue: member.email?.toLowerCase() ?? null },
      "core.member.discord-id": { text: member.discordUserId ?? "", sortValue: member.discordUserId ?? null },
      "core.member.status": { text: member.active ? "Active" : "Inactive", sortValue: member.active ? 1 : 0 },
      "core.member.labels": { text: labelText, sortValue: labelText.toLocaleLowerCase(), empty: !labels.size },
    };
  },
  reportMemberIncluded(definition: Definition, member: Member, labels: Map<string, string>) {
    if (definition.roster === "active" && !member.active) return false;
    if (!definition.labelIds.length) return true;
    const current = new Set(labels.keys());
    return definition.labelMatch === "all" ? definition.labelIds.every((id) => current.has(id)) : definition.labelIds.some((id) => current.has(id));
  },
  reportRow(definition: Definition, id: string, label: string, values: Record<string, Cell>, href?: string): Row {
    return { id, label, href, cells: Object.fromEntries(definition.columns.map((column) => [column.key, values[column.key] ?? { text: "N/A", sortValue: null }])) };
  },
  filterAndSortReportRows(definition: Definition, rows: Row[]) {
    const key = definition.sort.column.key; const sign = definition.sort.direction === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => sign * String(a.cells[key]?.sortValue ?? "").localeCompare(String(b.cells[key]?.sortValue ?? "")) || a.id.localeCompare(b.id));
  },
};
(globalThis as Record<string, unknown>).__choresReportSdk = reportSdk;
const stand_in = Object.keys(reportSdk).map((name) => `export const ${name} = (...args) => globalThis.__choresReportSdk.${name}(...args);`).join("\n");
registerHooks({ resolve: (specifier, context, next) => specifier === "@lancerlogin/module-sdk/api" ? { url: `data:text/javascript,${encodeURIComponent(stand_in)}`, shortCircuit: true } : next(specifier, context) });
const { choresReportHandlers } = await import("../src/reports.ts");

const november = { from: "2026-11-01", to: "2026-11-30", today: "2026-11-29" };
const definition = (columns: string[], extra: Partial<Definition> = {}) => ({
  version: 2, dataset: "", groupBy: [], period: { type: "custom" }, roster: "all", meetingType: "all", labelIds: [], labelMatch: "any", membership: "current",
  columns: columns.map((key) => ({ key })), columnFilters: [], sort: { column: { key: columns[0]! }, direction: "asc" }, ...extra,
}) as never;
const run = async (dataset: string, db: TestDatabase, def: never, context: { from?: string; to: string; today: string } = november) =>
  await choresReportHandlers[dataset]!(db as never, def, context) as unknown as Row[];
const text = (rows: Row[], key: string) => Object.fromEntries(rows.map((row) => [row.id, row.cells[key]!.text]));

function seed() {
  const db = createTestDatabase();
  const member = (id: string, externalId: string, first: string, last: string, active = 1) =>
    db.run("INSERT INTO members(id,installation_id,external_id,first_name,last_name,email,discord_user_id,active) VALUES (?,?,?,?,?,?,?,?)", id, "primary", externalId, first, last, `${first}.${last}`.toLowerCase().replace(/ /g, ".") + "@example.test", null, active);
  const savedNames: Record<string, string> = { "m-a": "Test Student A", "m-b": "Test Student B", "m-c": "Test Student C", "m-gone": "Test Student Gone" };
  member("m-a", "TS-A", "Test Student", "A"); member("m-b", "TS-B", "Test Student", "B"); member("m-c", "TS-C", "Test Student", "C", 0); member("m-gone", "TS-GONE", "Test Student", "Gone");
  const assignment = (id: string, runDate: string, chore: string, slot: number, memberId: string | null, status: LedgerRow["status"], done = 0, dryRun = 0) =>
    db.run("INSERT INTO chores_assignments(installation_id,id,run_date,dry_run,chore_page_id,chore_name,slot,member_id,member_name,status,done,created_ms,updated_ms) VALUES ('primary',?,?,?,?,?,?,?,?,?,?,1,1)",
      id, runDate, dryRun, `page-${chore}`, chore, slot, memberId, memberId ? savedNames[memberId]! : null, status, done);
  assignment("a1", "2026-11-02", "Sweep floor", 0, "m-a", "assigned", 1);
  assignment("a2", "2026-11-03", "Sweep floor", 0, "m-a", "reassigned", 0); // reassigned away at 3:30
  assignment("a3", "2026-11-03", "Sweep floor", 0, "m-b", "replacement", 1);
  assignment("a4", "2026-11-04", "Empty bins", 0, "m-a", "assigned", 0);
  assignment("a5", "2026-11-04", "Empty bins", 1, null, "unfilled");
  assignment("a6", "2026-11-04", "Empty bins", 0, "m-b", "assigned", 1, 1); // dry run
  assignment("a7", "2026-11-05", "Wipe benches", 0, "m-gone", "assigned", 1);
  assignment("a8", "2026-10-20", "Sweep floor", 0, "m-b", "assigned", 0); // before the period
  assignment("a9", "2026-11-05", "Sweep floor", 0, "m-c", "assigned", 1); // inactive member
  assignment("a10", "2026-11-05", "Empty bins", 0, "m-a", "assigned", 1);
  assignment("a11", "2026-11-05", "Wipe benches", 1, "m-a", "replacement", 0); // a second chore the same day counts once
  // The member leaves the roster: Core removes the row and the assignment keeps only the saved name.
  db.run("DELETE FROM members WHERE id='m-gone'");
  memberLabels.clear(); memberLabels.set("m-a", new Map([["label-build", "Test Label Build"]]));
  return db;
}

test("the manifest declares both datasets for chores.manage, dated by Attendance's reporting start date", () => {
  const datasets = manifest.reportDatasets;
  assert.deepEqual(datasets.map((dataset) => dataset.id), ["chores.assignments", "chores.members"]);
  assert.deepEqual(Object.keys(choresReportHandlers).sort(), datasets.map((dataset) => dataset.id).sort(), "one handler per dataset");
  const operators = { text: ["contains", "equals", "empty", "not_empty"], number: ["minimum", "equals", "maximum", "between", "empty", "not_empty"], date: ["contains", "equals", "minimum", "maximum", "between", "empty", "not_empty"] };
  for (const dataset of datasets) {
    const fields = new Map<string, (typeof dataset.fields)[number]>(dataset.fields.map((field) => [field.id, field]));
    assert.equal(dataset.capability, "chores.manage");
    assert.ok(manifest.capabilities.some((capability) => capability.id === dataset.capability));
    assert.equal(dataset.baselineModule, "attendance");
    assert.ok((dataset.filters as readonly string[]).includes("period"), "baselineModule needs the period filter");
    assert.equal(fields.size, dataset.fields.length, "field IDs are unique");
    assert.ok(fields.has(dataset.rowIdentity));
    for (const field of dataset.fields) assert.deepEqual(field.filterOperators, operators[field.valueType], field.id);
    for (const column of dataset.defaultColumns) assert.ok(fields.has(column), column);
    assert.equal(fields.get(dataset.defaultSort.field)?.sortable, true);
    for (const field of dataset.groupBy) assert.equal(fields.get(field)?.kind, "dimension");
  }
  // Shared roster fields must be identical wherever they appear, or Core refuses the plugin.
  const core = (index: number) => JSON.stringify(datasets[index]!.fields.filter((field) => field.id.startsWith("core.member.")));
  assert.equal(core(0), core(1));
  assert.equal(datasets[1]!.rowIdentity, "core.member.identity");
});

test("assignments: one row per real assignment in the period, with status, Done and the member", async () => {
  const db = seed();
  const columns = ["chores.assignment.date", "chores.assignment.chore", "core.member.name", "core.member.email", "core.member.identity", "chores.assignment.status", "chores.assignment.done"];
  let prepared = 0; const counting = { prepare: (sql: string) => { prepared += 1; return db.prepare(sql); } } as unknown as TestDatabase;
  const rows = await run("chores.assignments", counting, definition(columns));
  assert.ok(prepared <= 2, `one roster read and one assignments read (${prepared})`);
  // The dry run (a6) and the October row (a8) are left out.
  assert.deepEqual(rows.map((row) => row.id).sort(), ["a1", "a10", "a11", "a2", "a3", "a4", "a5", "a7", "a9"]);
  assert.deepEqual(text(rows, "chores.assignment.status"), { a1: "Assigned", a2: "Reassigned", a3: "Replacement", a4: "Assigned", a5: "Unfilled", a7: "Assigned", a9: "Assigned", a10: "Assigned", a11: "Replacement" });
  assert.deepEqual(text(rows, "chores.assignment.done"), { a1: "Yes", a2: "No", a3: "Yes", a4: "No", a5: "No", a7: "Yes", a9: "Yes", a10: "Yes", a11: "No" });
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get("a1")!.cells["chores.assignment.date"]!.text, "2026-11-02");
  assert.equal(byId.get("a1")!.cells["chores.assignment.chore"]!.text, "Sweep floor");
  // A member on the roster has Core's fields and a roster link.
  assert.equal(byId.get("a1")!.cells["core.member.name"]!.text, "Test Student A");
  assert.equal(byId.get("a1")!.cells["core.member.email"]!.text, "test.student.a@example.test");
  assert.equal(byId.get("a1")!.cells["core.member.identity"]!.text, "m-a");
  assert.equal(byId.get("a1")!.href, "/roster/TS-A");
  // A removed member keeps the saved name and has no other roster fields; an unfilled slot has no member.
  assert.equal(db.rows<{ member_id: string | null }>("SELECT member_id FROM chores_assignments WHERE id='a7'")[0]!.member_id, null);
  assert.equal(byId.get("a7")!.cells["core.member.name"]!.text, "Test Student Gone");
  assert.equal(byId.get("a7")!.cells["core.member.identity"]!.empty, true);
  assert.equal(byId.get("a7")!.cells["core.member.email"]!.text, "");
  assert.equal(byId.get("a7")!.href, undefined);
  assert.equal(byId.get("a5")!.cells["core.member.name"]!.empty, true);
});

test("assignments: no start date means all history; the period end is inclusive", async () => {
  const db = seed();
  const all = await run("chores.assignments", db, definition(["chores.assignment.date"]), { to: "2026-11-30", today: "2026-11-29" });
  assert.ok(all.some((row) => row.id === "a8"), "the October row is in");
  assert.ok(!all.some((row) => row.id === "a6"), "dry runs never are");
  const oneDay = await run("chores.assignments", db, definition(["chores.assignment.date"]), { from: "2026-11-04", to: "2026-11-04", today: "2026-11-29" });
  assert.deepEqual(oneDay.map((row) => row.id).sort(), ["a4", "a5"]);
});

test("assignments: a label filter keeps only rows of members holding the label today", async () => {
  const db = seed();
  const rows = await run("chores.assignments", db, definition(["core.member.name"], { labelIds: ["label-build"] }));
  assert.deepEqual(rows.map((row) => row.id).sort(), ["a1", "a10", "a11", "a2", "a4"]);
});

test("members: days assigned and days Done in the period, counted by the ledger's rules", async () => {
  const db = seed();
  const columns = ["core.member.name", "chores.member.days-assigned", "chores.member.days-done"];
  let prepared = 0; const counting = { prepare: (sql: string) => { prepared += 1; return db.prepare(sql); } } as unknown as TestDatabase;
  const rows = await run("chores.members", counting, definition(columns));
  assert.ok(prepared <= 2, `one roster read and one assignments read (${prepared})`);
  // The removed member has no roster row; every member on the roster has a row, zero or not.
  assert.deepEqual(rows.map((row) => row.id).sort(), ["m-a", "m-b", "m-c"]);
  // A: 11-02, 11-04 and 11-05 (two chores, one day); 11-03 was reassigned away. Done on 11-02 and 11-05.
  // B: the 11-03 replacement only; the dry run and the October day are out. C: one day, Done.
  assert.deepEqual(text(rows, "chores.member.days-assigned"), { "m-a": "3", "m-b": "1", "m-c": "1" });
  assert.deepEqual(text(rows, "chores.member.days-done"), { "m-a": "2", "m-b": "1", "m-c": "1" });
  assert.equal(rows.find((row) => row.id === "m-a")!.cells["chores.member.days-assigned"]!.sortValue, 3);

  // The same numbers as ledger.ts gives for every stored row, dry runs included, from the period start.
  const ledger = db.rows<{ memberId: string | null; runDate: string; dryRun: number; status: LedgerRow["status"]; done: number }>("SELECT member_id AS memberId,run_date AS runDate,dry_run AS dryRun,status,done FROM chores_assignments")
    .map((row): LedgerRow => ({ ...row, dryRun: Boolean(row.dryRun), done: Boolean(row.done) }));
  const assigned = assignedDays(ledger, november.from); const credited = creditedDays(ledger, november.from);
  for (const row of rows) {
    assert.equal(row.cells["chores.member.days-assigned"]!.sortValue, assigned.get(row.id) ?? 0, row.id);
    assert.equal(row.cells["chores.member.days-done"]!.sortValue, credited.get(row.id) ?? 0, row.id);
  }

  const allHistory = await run("chores.members", db, definition(columns), { to: "2026-11-30", today: "2026-11-29" });
  assert.deepEqual(text(allHistory, "chores.member.days-assigned"), { "m-a": "3", "m-b": "2", "m-c": "1" });
  assert.deepEqual(text(allHistory, "chores.member.days-done"), { "m-a": "2", "m-b": "1", "m-c": "1" });
});

test("members: Core's roster and label filters apply", async () => {
  const db = seed();
  const active = await run("chores.members", db, definition(["core.member.name"], { roster: "active" }));
  assert.deepEqual(active.map((row) => row.id).sort(), ["m-a", "m-b"], "the inactive member is left out");
  const labelled = await run("chores.members", db, definition(["core.member.name"], { labelIds: ["label-build"] }));
  assert.deepEqual(labelled.map((row) => row.id), ["m-a"]);
  assert.equal(labelled[0]!.cells["core.member.name"]!.text, "Test Student A");
});
