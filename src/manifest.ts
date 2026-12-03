// Module definition. It imports nothing, so the plugin's own unit tests can read it without a Core checkout.
const tables = [
  "chores_settings", "chores_label_rules", "chores_notion", "chores_catalog", "chores_runs", "chores_crew",
  "chores_assignments", "chores_sync", "chores_events", "chores_gate_events", "chores_log_rows",
] as const;

const manifest = {
  id: "chores",
  label: "Chores",
  description: "Assigns rotating shop chores to members checked in at a meeting, records them in Notion and announces them in Discord.",
  contractVersion: 1,
  available: true,
  dependencies: [],
  // Notion through Core's one connection (SDK 1.8.0). Core refuses anything not declared here. The token is saved in
  // Settings > Integrations > Notion; an Admin chooses the database for each binding on the Chores setup page and matches
  // its columns there (SDK 1.12.0): Core stores the matches by Notion's IDs, so the columns may have any names. Who is which
  // Notion account comes from Core's people matching (SDK 1.10.0), so Chores has no People database. No email addresses.
  notion: {
    users: ["retrieve"],
    bindings: [
      { id: "chores", label: "Chores database", reason: "The list of chores, how many people each needs and the days it runs, and each chore's checklist. Read only.", required: true, kind: "data_source", operations: ["retrieve", "query", "pages.content"], columns: [
        { id: "name", label: "Name", types: ["title"], required: true, help: "The chore" },
        { id: "area", label: "Area", types: ["select"], required: true, help: "Where in the shop", aliases: ["Location", "Zone"] },
        { id: "active", label: "Active", types: ["checkbox"], required: true, help: "Unticked chores are never picked", aliases: ["Enabled", "In use"] },
        { id: "peopleNeeded", label: "People needed", types: ["number"], required: true, help: "How many members it takes", aliases: ["People", "Headcount", "Crew size"] },
        { id: "days", label: "Days", types: ["multi_select"], required: true, help: "The weekdays it runs", aliases: ["Weekdays", "Day"] },
        { id: "notes", label: "Notes", types: ["rich_text"], required: true, help: "Shown with the chore", aliases: ["Description", "Instructions"] },
      ] },
      { id: "log", label: "Chore log database", reason: "One row per chore per day, with everyone on it. Chores adds and updates rows, and removes only its own test row.", required: true, kind: "data_source", operations: ["retrieve", "query", "pages.create", "pages.retrieve", "pages.update", "pages.trash"], columns: [
        { id: "name", label: "Name", types: ["title"], required: true, help: "The row's title" },
        { id: "date", label: "Date", types: ["date"], required: true, help: "The day of the chore" },
        { id: "chore", label: "Chore", types: ["relation"], required: true, help: "Must relate to the Chores database", relatesTo: "chores" },
        { id: "person", label: "Person", types: ["people"], required: true, help: "Everyone assigned to the chore that day", aliases: ["Assignee", "Member", "Who"] },
        { id: "status", label: "Status", types: ["select"], required: true, help: "Chores writes the options below", options: [
          { id: "assigned", label: "Assigned" }, { id: "missed", label: "Missed", aliases: ["Not done", "Missed chore"] },
        ] },
        { id: "done", label: "Done", types: ["checkbox"], required: true, help: "Ticked in Notion for everyone on the row; Chores only reads it", aliases: ["Completed", "Finished"] },
        { id: "assignedBy", label: "Assigned by", types: ["rich_text"], required: true, help: "Who or what made the assignment" },
      ] },
    ],
  },
  // The label says what holding it reveals: Chores reads who is checked in today, without Attendance's own capability.
  capabilities: [{ id: "chores.manage", label: "Manage Chores (sees who is checked in today)", operator: true }],
  // Today's chores. Operators holding chores.manage see it too; the routes behind it accept Admins and Operators.
  navigation: [{ label: "Chores", path: "/chores" }],
  // Admin only: Core shows a module settings page to Operators only when its dashboard page is marked for them.
  settings: [{ label: "Chores", path: "/settings/chores" }],
  // Leave the version at 1: Core does not update an installed module's setup version, so raising it would lock setup.
  setup: {
    version: 1,
    steps: [
      { id: "notion-connection", label: "Verified Notion databases", required: true },
      { id: "person-write-check", label: "Person-write check in the Chore log", required: true },
    ],
  },
  // Plans the day's passes when they are due, then writes the Chore log, posts to Discord and keeps the catalogue and Done
  // copies fresh: one unit of work per scheduler slice.
  jobs: [{ id: "chores.run", interval: 300_000, label: "Chores: assign, deliver and sync" }],
  discordCommands: [],
  // Handlers in src/reports.ts. Both date by Attendance's reporting start date, as picking does (SDK 1.11.0). The core.member.*
  // fields repeat Core's coreMemberReportFieldDefinitions() word for word, because this file imports nothing; Core rejects a
  // shared field whose definition differs. Filter operators are Core's reportFilterOperators for the field's value type.
  reportDatasets: [
    {
      id: "chores.assignments", label: "Chore assignments", description: "One row per chore assignment: date, chore, member, status and whether it was ticked Done. Dry runs are left out.",
      rowIdentity: "chores.assignment.id", capability: "chores.manage", baselineModule: "attendance",
      fields: [
        { id: "chores.assignment.id", label: "Assignment record ID", group: "Chore assignment", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "chores.assignment.date", label: "Date", group: "Chore assignment", kind: "dimension", valueType: "date", sortable: true, filterOperators: ["contains", "equals", "minimum", "maximum", "between", "empty", "not_empty"] },
        { id: "chores.assignment.chore", label: "Chore", group: "Chore assignment", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "chores.assignment.status", label: "Status", group: "Chore assignment", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "chores.assignment.done", label: "Done", group: "Chore assignment", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.identity", label: "Member record ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.name", label: "Member", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.id", label: "Member ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.email", label: "Email", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.discord-id", label: "Discord ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.status", label: "Roster status", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.labels", label: "Current labels", group: "Roster", kind: "dimension", valueType: "text", sortable: false, filterOperators: ["contains", "equals", "empty", "not_empty"] },
      ],
      // No roster filter: its default (active members only) would hide unfilled slots and removed members' chores.
      filters: ["period", "labels"], groupBy: ["chores.assignment.id"],
      defaultColumns: ["chores.assignment.date", "chores.assignment.chore", "core.member.name", "chores.assignment.status", "chores.assignment.done"],
      defaultSort: { field: "chores.assignment.date", direction: "desc" },
      relationships: [{ dataset: "core.members", localField: "core.member.identity", foreignField: "core.member.identity" }],
    },
    {
      id: "chores.members", label: "Members - Chores", description: "Member-level chore days: days assigned a chore, Done or not, and days ticked Done.",
      rowIdentity: "core.member.identity", capability: "chores.manage", baselineModule: "attendance",
      fields: [
        { id: "core.member.identity", label: "Member record ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.name", label: "Member", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.id", label: "Member ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.email", label: "Email", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.discord-id", label: "Discord ID", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.status", label: "Roster status", group: "Roster", kind: "dimension", valueType: "text", sortable: true, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "core.member.labels", label: "Current labels", group: "Roster", kind: "dimension", valueType: "text", sortable: false, filterOperators: ["contains", "equals", "empty", "not_empty"] },
        { id: "chores.member.days-assigned", label: "Days assigned a chore", group: "Chores", kind: "measure", valueType: "number", sortable: true, filterOperators: ["minimum", "equals", "maximum", "between", "empty", "not_empty"] },
        { id: "chores.member.days-done", label: "Days chores done", group: "Chores", kind: "measure", valueType: "number", sortable: true, filterOperators: ["minimum", "equals", "maximum", "between", "empty", "not_empty"] },
      ],
      filters: ["period", "roster", "labels"], groupBy: ["core.member.identity"],
      defaultColumns: ["core.member.name", "chores.member.days-assigned", "chores.member.days-done"],
      defaultSort: { field: "core.member.name", direction: "asc" },
      relationships: [{ dataset: "core.members", localField: "core.member.identity", foreignField: "core.member.identity" }],
    },
  ],
  apiRoutes: [
    { path: "/admin/chores", match: "prefix", access: "workspace" },
    { path: "/module-setup/chores", match: "prefix", access: "setup" },
  ],
  tablePrefix: "chores_",
  persistence: { tables: [...tables], sharedFields: [], transientAuthority: [] },
  // Only settings and label rules travel in a backup. Core's Notion token and bindings travel in Core's part of an
  // entire-installation backup. After a restore an Admin verifies the databases and runs the Person-write check again, and
  // runs, crews, assignments and sync state start empty and are rebuilt from Notion.
  // Version 2 (v1.1.0) adds the meeting-relative schedule to chores_settings; older backups restore on fixed times.
  // Version 3 (v1.2.0) adds the kiosk notice and gate; older backups restore with the notice on and the gate off.
  // Version 4 (v1.3.0) adds the pairing switch; older backups restore with pairing on.
  // Version 5 (v1.3.0) retires dry-run; an older backup that was in dry-run restores with Chores off. The shared Chore log rows
  // (v1.7.0) change no backed-up table, so the version stays 5.
  backup: {
    version: 5,
    tables: ["chores_settings", "chores_label_rules"],
    nonPortableTables: ["chores_notion", "chores_catalog", "chores_runs", "chores_crew", "chores_assignments", "chores_sync", "chores_events", "chores_gate_events", "chores_log_rows"],
  },
  lifecycle: {
    cleanupTargets: [
      "chores_events", "chores_sync", "chores_assignments", "chores_crew", "chores_runs", "chores_catalog",
      "chores_notion", "chores_label_rules", "chores_settings",
      "platform_module_setup_progress:chores", "platform_module_assignments:chores",
      // Appended in v1.2.0: Core keeps deletion progress by position.
      "chores_gate_events",
      // Appended in v1.7.0.
      "chores_log_rows",
    ],
  },
  deletedData: ["Chores settings and label rules, the checked layouts of its Notion databases and the Person-write check result, the chores catalogue copy (with its copies of the chore checklists), runs, crews, assignments and the record of each day's Chore log rows, sync state, the Chores event log and the kiosk gate log. Nothing in Notion is deleted."],
} as const;

export default manifest;
