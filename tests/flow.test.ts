// A chores day end to end through the routes and the job: settings, the assignment pass, Chore log rows, the Discord post,
// the replacement pass, a hand reassignment, the Done copy and Preview chores. Core's projections are stand-in fixtures; Notion and
// Discord are stubs. Every member is synthetic ("Test Student A", @example.test).
import "./helpers/sdk-hooks.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/harness.ts";
import { choreRow, ids, notionResponse, personA, personB, seed, stubNotion } from "./helpers/notion-stub.ts";
import { attendance, baselines, labels, peopleAccounts, roster } from "./helpers/module-sdk-stub.ts";
const { default: api } = await import("../src/api.ts");
const { step } = await import("../src/job.ts");
const { forgetChannelNames } = await import("../src/today.ts");
const { localDate } = await import("../src/time.ts");

const zone = "America/New_York";
const members = ["A", "B", "C", "D", "E", "F"].map((letter, index) => ({
  id: `m-${letter.toLowerCase()}`, externalId: `90${index + 1}`, firstName: "Test Student", lastName: letter, email: `student.${letter.toLowerCase()}@example.test`,
  discordUserId: index < 4 ? `93000000000000000${index + 1}` : null, labels: [{ id: index % 2 ? "label-code" : "label-build", name: index % 2 ? "Test Code" : "Test Build" }],
}));
const chores = [
  choreRow({ id: "d0000000-0000-4000-8000-000000000001", name: "Classroom", peopleNeeded: 2 }),
  choreRow({ id: "d0000000-0000-4000-8000-000000000002", name: "Sweep pit" }),
  choreRow({ id: "d0000000-0000-4000-8000-000000000003", name: "Whiteboards" }),
  choreRow({ id: "d0000000-0000-4000-8000-000000000004", name: "Retired chore", active: false }),
];

async function day(run: (h: ReturnType<typeof createHarness>, notion: ReturnType<typeof stubNotion>, today: string) => Promise<void>) {
  const notion = stubNotion();
  forgetChannelNames();
  try {
    const h = createHarness(api);
    for (const member of members.slice(2)) h.test.run("INSERT INTO members(id,installation_id,external_id,first_name,last_name,email) VALUES (?,?,?,?,?,?)", member.id, "primary", member.externalId, member.firstName, member.lastName, member.email);
    h.test.run("INSERT INTO member_labels(id,installation_id,name) VALUES ('label-build','primary','Test Build'),('label-code','primary','Test Code'),('label-exempt','primary','Test Chores exempt')");
    const today = localDate(Date.now(), zone);
    attendance.available = true;
    attendance.meetings = { [today]: [{ id: "meeting-1", title: "Test build session", startsAt: `${today}T19:00:00.000Z`, endsAt: `${today}T22:00:00.000Z`, required: true, audienceMode: "all", audienceLabelIds: [] }] };
    attendance.present = { [today]: members.slice(0, 5).map((member) => ({ memberId: member.id, meetingId: "meeting-1", firstCheckInAt: `${today}T19:05:00.000Z`, checkedOut: false })) };
    attendance.expected = { [today]: members.map((member) => ({ memberId: member.id, expected: true, reason: "expected" })) };
    roster.members = members;
    labels.rows = [{ id: "label-build", name: "Test Build", active: true }, { id: "label-code", name: "Test Code", active: true }, { id: "label-exempt", name: "Test Chores exempt", active: true }];
    baselines.attendance = null;
    peopleAccounts.rows = [
      { memberId: "m-a", externalId: "901", name: "Test Student A", notionUserId: personA, matched: true },
      { memberId: "m-b", externalId: "902", name: "Test Student B", notionUserId: personB, matched: true },
    ];
    seed(notion, ids.choresSource, chores);
    await h.connect();
    h.settings({ enabled: true });
    // Due all day long, wherever the clock is, except in the first minute after local midnight.
    h.test.run("UPDATE chores_settings SET assign_time='00:00',reassign_time='23:59',discord_channel_id='910000000000000001' WHERE installation_id='primary'");
    await run(h, notion, today);
  } finally { notion.restore(); }
}

const live = (h: ReturnType<typeof createHarness>, today: string) =>
  h.test.rows<{ id: string; choreName: string; slot: number; memberId: string | null; status: string; notionState: string; notionPageId: string | null; done: number }>(
    "SELECT id,chore_name AS choreName,slot,member_id AS memberId,status,notion_state AS notionState,notion_page_id AS notionPageId,done FROM chores_assignments WHERE run_date=? ORDER BY chore_name,slot,created_ms", today);
const logRows = (notion: ReturnType<typeof stubNotion>) => notion.rows.get(ids.logSource)!.filter((row: any) => !row.in_trash);
const titleOf = (row: any) => row.properties.Name.title.map((part: any) => part.text?.content ?? part.plain_text).join("");

test("settings: times, labels and the Discord channel are checked before they are saved", () => day(async (h) => {
  const settings = await h.admin("GET", "/settings");
  assert.equal(settings.status, 200);
  assert.equal(settings.body.reportingStartDate, null);
  const save = (body: Record<string, unknown>) => h.admin("PUT", "/settings", { revision: settings.body.revision, ...body });
  assert.equal((await save({ assignTime: "15:00", reassignTime: "14:59" })).body.field, "reassignTime");
  assert.equal((await save({ excludedLabelIds: ["label-exempt"], teamLabelIds: ["label-exempt"] })).status, 400);
  assert.equal((await save({ teamLabelIds: ["label-gone"] })).body.field, "teamLabelIds");
  h.discord.state.hidden.add("910000000000000002");
  assert.equal((await save({ discordChannelId: "910000000000000002" })).body.code, "discord_channel_unavailable");
  const saved = await save({ assignTime: "15:00", reassignTime: "15:30", excludedLabelIds: ["label-exempt"], teamLabelIds: ["label-build", "label-code"] });
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.body.excludedLabelIds, saved.body.teamLabelIds.sort(), saved.body.revision], [["label-exempt"], ["label-build", "label-code"], settings.body.revision + 1]);
  assert.equal((await save({ enabled: true })).status, 409, "the revision moved, so the old page is stale");
  assert.equal((await h.admin("PUT", "/settings", { revision: saved.body.revision, dryRun: true })).status, 400, "dry-run is retired");
  assert.equal("dryRun" in saved.body, true, "the view still says false, for older pages");
  assert.equal(saved.body.dryRun, false);
  // Pairing: on by default; off keeps the team labels saved, picking sees no teams, and the switch is audited.
  assert.equal(saved.body.pairTeams, true);
  assert.equal((await h.admin("PUT", "/settings", { revision: saved.body.revision, pairTeams: "no" })).body.field, "pairTeams");
  const { loadDay } = await import("../src/run.ts");
  assert.ok((await loadDay(h.db as any, Date.now())).eligible.some((member) => member.teamLabelIds.length), "pairing on: picking sees team labels");
  const unpaired = await h.admin("PUT", "/settings", { revision: saved.body.revision, pairTeams: false });
  assert.deepEqual([unpaired.status, unpaired.body.pairTeams, unpaired.body.teamLabelIds.sort()], [200, false, ["label-build", "label-code"]]);
  assert.ok((await loadDay(h.db as any, Date.now())).eligible.every((member) => !member.teamLabelIds.length), "pairing off: picking sees no teams");
  assert.equal(h.test.rows("SELECT 1 FROM audit_log WHERE action='chores.pairing_off'").length, 1);
  const channels = await h.admin("GET", "/discord/channels");
  assert.deepEqual(channels.body, { connected: true, channels: [{ id: "910000000000000002", name: "general", category: null }, { id: "910000000000000001", name: "chores", category: "Build season" }] });
  assert.equal((await h.admin("GET", "/settings", undefined, "operator")).status, 403);
  assert.equal((await h.admin("GET", "/labels")).body.labels.length, 3);
}));

test("a day: assignment, Chore log, Discord, replacement, a hand reassignment and the Done copy", () => day(async (h, notion, today) => {
  await h.drain();
  let rows = live(h, today);
  assert.equal(rows.length, 4, "Classroom needs two, the others one; the inactive chore is left out");
  assert.ok(rows.every((row) => row.status === "assigned" && row.notionState === "created" && row.notionPageId));
  assert.equal(new Set(rows.map((row) => row.memberId)).size, 4, "nobody has two chores");
  assert.equal(logRows(notion).length, 4);
  const withPerson = logRows(notion).filter((row: any) => row.properties.Person?.people?.length);
  assert.ok(withPerson.every((row: any) => [personA, personB].includes(row.properties.Person.people[0].id)), "Person only for matched members");
  // One post, pinging exactly the assigned members who have Discord.
  assert.equal(h.discord.state.sent.length, 1);
  const post = h.discord.state.sent[0]!.body;
  assert.match(post.content, /^\*\*Chores – /);
  const pinged = rows.map((row) => members.find((member) => member.id === row.memberId)!.discordUserId).filter(Boolean).sort();
  assert.deepEqual([...post.allowed_mentions.users].sort(), pinged);
  assert.deepEqual(post.allowed_mentions.parse, []);

  // Today's chores, as an Operator.
  const page = await h.admin("GET", "/today", undefined, "operator");
  assert.equal(page.status, 200);
  assert.equal(page.body.assign.discord.state, "sent");
  assert.equal(page.body.channel.name, "chores");
  assert.equal(page.body.canRunReassign, true);
  assert.equal(page.body.preview.lines.length, 3);

  // A holder goes home; the replacement pass replaces them from checked-in members with no chore.
  const leaving = rows.find((row) => row.memberId !== "m-f")!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  const replaced = await h.admin("POST", "/today/reassign", { date: today });
  assert.equal(replaced.status, 200, replaced.text);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).body.code, "already_run");
  await h.drain();
  rows = live(h, today);
  const retired = rows.find((row) => row.id === leaving.id)!;
  assert.equal(retired.status, "reassigned");
  const replacement = rows.find((row) => row.status === "replacement" || row.status === "unfilled" && row.choreName === leaving.choreName && row.slot === leaving.slot)!;
  assert.ok(replacement);
  const retiredPage = notion.pages.get(retired.notionPageId!);
  assert.equal(retiredPage.properties.Status.select.id, "stat-2", "the old row says Reassigned (not checked in)");
  assert.equal(h.discord.state.sent.length, 2);
  assert.equal(h.discord.state.sent[1]!.body.message_reference.message_id, h.discord.state.sent[0]!.id, "the change is a reply to the post");
  assert.doesNotMatch(h.discord.state.sent[1]!.body.content, new RegExp(members.find((member) => member.id === leaving.memberId)!.discordUserId ?? "^$"), "the absent member is named, not pinged");

  // A hand reassignment: the suggestion first, a stale holder refused.
  // F arrives late, checked in with no chore: the only option.
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });
  const target = rows.find((row) => row.status === "assigned")!;
  const options = await h.admin("GET", `/today/reassign-options?assignment=${target.id}`, undefined, "operator");
  assert.equal(options.status, 200);
  assert.ok(options.body.options.some((option: { memberId: string }) => option.memberId === "m-f"));
  assert.deepEqual(options.body.suggested, options.body.options[0]);
  assert.equal((await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: "m-nobody", memberId: "m-f" }, "operator")).status, 409);
  assert.equal((await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: "m-a-not-here" }, "operator")).status, 409);
  const moved = await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: "m-f" }, "operator");
  assert.equal(moved.status, 200, moved.text);
  assert.ok(moved.body.assignments.some((row: { memberId: string; status: string }) => row.memberId === "m-f" && row.status === "replacement"));
  await h.drain();
  assert.equal(h.discord.state.sent.length, 3, "a reply names the hand reassignment");
  assert.equal(notion.pages.get(live(h, today).find((row) => row.id === target.id)!.notionPageId!).properties.Status.select.id, "stat-2");

  // Done ticked in Notion reaches the copy on the next Done sweep.
  const ticked = live(h, today).find((row) => row.status === "assigned" && row.notionPageId)!;
  const tickedPage = notion.pages.get(ticked.notionPageId!);
  tickedPage.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  tickedPage.last_edited_time = new Date(Date.now() + 1000).toISOString();
  for (let index = 0; index < 5 && await step(h.db, h.services() as any, Date.now() + 11 * 60_000) === "worked"; index++);
  assert.equal(live(h, today).find((row) => row.id === ticked.id)!.done, 1);
}));

test("a Chore log row Notion already has is adopted, not made twice", () => day(async (h, notion, today) => {
  await h.drain(); // catalogue, plan, post, rows
  const before = logRows(notion).length;
  // Forget one row locally as if the create's answer was lost, with the row still in Notion.
  const row = live(h, today)[0]!;
  h.test.run("UPDATE chores_assignments SET notion_state='uncertain',notion_page_id=NULL,updated_ms=0 WHERE id=?", row.id);
  await h.drain();
  assert.equal(logRows(notion).length, before, "no second row");
  assert.equal(live(h, today)[0]!.notionState, "created");
  assert.ok(logRows(notion).some((page: any) => titleOf(page) === `${row.choreName} #${row.slot + 1} – ${today}`));
  // No member names in the Chore log: Person says who.
  assert.ok(logRows(notion).every((page: any) => !/Test Student/.test(titleOf(page))));
}));

test("Preview chores picks for today's meeting as if every expected member were checked in, and writes nothing", () => day(async (h, notion, today) => {
  const writes = () => ["chores_runs", "chores_crew", "chores_assignments"].map((table) => h.test.rows(`SELECT 1 FROM ${table}`).length).join();
  // Never turned on: before the job's first read of the Chores database there's nothing to go on; while off the job reads it
  // (and only that), so the preview works before anyone turns Chores on.
  h.settings({ enabled: false });
  assert.equal((await h.admin("POST", "/preview", {})).body.empty, "catalog_unread");
  await h.drain();
  assert.equal(h.test.rows("SELECT 1 FROM chores_runs").length, 0, "nothing runs while off");
  assert.ok(h.test.rows("SELECT 1 FROM chores_catalog").length, "the catalogue is read while off");
  assert.equal((await h.admin("POST", "/today/assign", { date: today })).body.code, "chores_off", "no hand-run pass while off");
  h.test.run("UPDATE chores_sync SET last_error='notion_unavailable' WHERE stream='catalog'");
  const active = h.test.rows<{ id: string }>("SELECT page_id AS id FROM chores_catalog WHERE active=1").map((row) => row.id);
  h.test.run("UPDATE chores_catalog SET active=0");
  assert.equal((await h.admin("POST", "/preview", {})).body.empty, "catalog_error", "a failed sweep is not 'no chores'");
  h.test.run("UPDATE chores_sync SET last_error=NULL WHERE stream='catalog'");
  assert.equal((await h.admin("POST", "/preview", {})).body.empty, "no_chores");
  for (const id of active) h.test.run("UPDATE chores_catalog SET active=1 WHERE page_id=?", id);
  // One member exempt and the others on a team, so the reply names who was left out and why.
  const exempt = members[members.length - 1]!;
  roster.members = members.map((member) => ({ ...member, labels: member.id === exempt.id ? [{ id: "label-exempt", name: "Test Chores exempt" }] : [{ id: "label-build", name: "Test Build" }] }));
  const settings = (await h.admin("GET", "/settings")).body;
  assert.equal((await h.admin("PUT", "/settings", { revision: settings.revision, excludedLabelIds: ["label-exempt"], teamLabelIds: ["label-build"] })).status, 200);
  const before = writes(), notionRows = logRows(notion).length, posts = h.discord.state.sent.length;
  const reply = await h.admin("POST", "/preview", {});
  assert.equal(reply.status, 200);
  const preview = reply.body;
  assert.deepEqual([preview.empty, preview.meeting.date, preview.meeting.title, preview.expected], [null, today, "Test build session", members.length]);
  const slots = preview.chores.flatMap((chore: any) => chore.slots);
  assert.equal(slots.length, 4, "every active chore's places, Classroom needing two");
  const picked = slots.filter((slot: any) => slot.memberId).map((slot: any) => slot.memberId);
  assert.equal(new Set(picked).size, picked.length, "one chore per member");
  assert.ok(!picked.includes(exempt.id));
  assert.ok(slots.filter((slot: any) => slot.memberId).every((slot: any) => slot.teams.includes("Test Build")));
  // Only the picked are named: members without a chore aren't sent to the page at all.
  assert.deepEqual([preview.excluded, preview.unpicked], [undefined, undefined]);
  assert.ok(!JSON.stringify(preview).includes(exempt.lastName));
  // Members not checked in are picked too: presence plays no part.
  attendance.present = {};
  assert.equal((await h.admin("POST", "/preview", {})).body.chores.flatMap((chore: any) => chore.slots).filter((slot: any) => slot.memberId).length, picked.length);
  assert.equal(writes(), before, "no run, crew or assignment rows");
  assert.equal(logRows(notion).length, notionRows, "nothing written to Notion");
  assert.equal(h.discord.state.sent.length, posts, "nothing posted to Discord");
  // No meeting today: the next one within a week; none at all: an empty preview. Admin only, POST only.
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  attendance.meetings = { [tomorrow]: [{ id: "meeting-2", title: "Test Saturday build", startsAt: `${tomorrow}T15:00:00.000Z`, endsAt: `${tomorrow}T18:00:00.000Z`, required: true, audienceMode: "all", audienceLabelIds: [] }] };
  attendance.expected[tomorrow] = attendance.expected[today]!;
  assert.equal((await h.admin("POST", "/preview", {})).body.meeting.title, "Test Saturday build");
  attendance.meetings = {};
  assert.equal((await h.admin("POST", "/preview", {})).body.empty, "no_meeting");
  attendance.available = false;
  assert.equal((await h.admin("POST", "/preview", {})).body.code, "attendance_unavailable");
  attendance.available = true;
  assert.equal((await h.admin("POST", "/preview", {}, "operator")).status, 403);
  assert.equal((await h.admin("GET", "/preview")).status, 405);
}));

test("migration 0006: an installation on in dry-run is switched off; dry-run is cleared everywhere", () => day(async (h) => {
  const { readFileSync } = await import("node:fs");
  const statements = readFileSync(new URL("../migrations/0006_retire_dry_run.sql", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("UPDATE"));
  const apply = () => { for (const sql of statements) h.test.run(sql); };
  h.test.run("UPDATE chores_settings SET enabled=1,dry_run=1,revision=5");
  apply();
  assert.deepEqual(h.test.rows("SELECT enabled,dry_run AS dryRun,revision FROM chores_settings"), [{ enabled: 0, dryRun: 0, revision: 6 }]);
  // Before 0006 has applied, a leftover dry_run counts as off: nothing runs and the kiosk shows nothing.
  h.test.run("UPDATE chores_settings SET enabled=1,dry_run=1");
  const { readSettings } = await import("../src/admin.ts");
  assert.equal((await readSettings(h.db as any, Date.now())).enabled, false);
  // An Admin's save clears it, so Chores can be turned on even from a row that kept dry_run (a backup taken in that window).
  const left = (await h.admin("GET", "/settings")).body;
  assert.equal((await h.admin("PUT", "/settings", { revision: left.revision, enabled: true })).body.enabled, true);
  h.test.run("UPDATE chores_settings SET dry_run=1");
  const other = (await h.admin("GET", "/settings")).body;
  assert.equal((await h.admin("PUT", "/settings", { revision: other.revision, kioskNotice: false })).body.enabled, false, "another card's save turns it off, never on");
  h.test.run("UPDATE chores_settings SET enabled=1,dry_run=0,revision=5");
  apply();
  assert.deepEqual(h.test.rows("SELECT enabled,dry_run AS dryRun,revision FROM chores_settings"), [{ enabled: 1, dryRun: 0, revision: 5 }], "a live installation stays on");
}));

test("Chores off picks, writes and posts nothing; no meeting skips the day; an uncertain Discord send waits for Retry", () => day(async (h, _notion, today) => {
  h.settings({ enabled: false });
  await h.drain(); // while off the job only reads the Chores catalogue
  assert.deepEqual(await h.job(), {});
  assert.equal(h.test.rows("SELECT * FROM chores_runs").length, 0);
  h.settings({ enabled: true });
  attendance.meetings[today] = [];
  await h.drain();
  assert.equal(h.test.rows<{ status: string; skipReason: string }>("SELECT status,skip_reason AS skipReason FROM chores_runs WHERE pass='assign'")[0]!.skipReason, "no_meeting");
  assert.equal((await h.admin("GET", "/today")).body.meeting, null);

  h.test.run("DELETE FROM chores_runs");
  attendance.meetings[today] = [{ id: "meeting-1", title: "Test build session", startsAt: `${today}T19:00:00.000Z`, endsAt: `${today}T22:00:00.000Z`, required: true, audienceMode: "all", audienceLabelIds: [] }];
  const { DiscordError } = await import("./helpers/harness.ts");
  h.discord.state.fail = (method) => method === "POST" ? new DiscordError(undefined) : undefined;
  await h.drain();
  assert.equal(h.test.rows<{ state: string }>("SELECT discord_state AS state FROM chores_runs WHERE pass='assign'")[0]!.state, "uncertain");
  assert.equal(h.discord.state.sent.length, 0);
  h.discord.state.fail = undefined;
  await h.drain();
  assert.equal(h.discord.state.sent.length, 0, "never resent on its own");
  assert.equal((await h.admin("POST", "/today/retry-discord", { date: today, pass: "assign" })).status, 200);
  await h.drain();
  assert.equal(h.discord.state.sent.length, 1);
}));

test("review fixes: Discord is claimed before sending, a failed log read charges no row, an empty catalogue doesn't spin", () => day(async (h, notion, today) => {
  // An empty Chores database: one sweep, then the pass records no_chores instead of reading Notion every slice.
  notion.rows.set(ids.choresSource, []);
  const slices = await h.drain();
  assert.ok(slices < 6, `the job stopped after ${slices} slices`);
  assert.equal(h.test.rows<{ reason: string }>("SELECT skip_reason AS reason FROM chores_runs WHERE pass='assign'")[0]!.reason, "no_chores");

  // Chores back; a Notion outage on the log read while the pass is planned.
  h.test.run("DELETE FROM chores_runs"); h.test.run("UPDATE chores_sync SET finished_ms=0,next_due_ms=0 WHERE stream='catalog'");
  seed(notion, ids.choresSource, chores);
  let sending: string | undefined;
  h.discord.state.fail = (method) => { if (method === "POST") sending = h.test.rows<{ state: string }>("SELECT discord_state AS state FROM chores_runs WHERE pass='assign'")[0]!.state; return undefined; };
  notion.on(new RegExp(`^POST /data_sources/${ids.logSource}/query$`), () => notionResponse({ object: "error", status: 500, code: "internal_server_error" }, 500));
  for (let index = 0; index < 20 && await step(h.db, h.services() as any, Date.now()) === "worked"; index++);
  assert.equal(sending, "uncertain", "the post was claimed as uncertain before it was sent");
  assert.ok(live(h, today).every((row) => row.notionState === "pending"), "no row was charged for the failed read");
  assert.equal(h.test.rows<{ attempts: number }>("SELECT MAX(attempts) AS attempts FROM chores_assignments")[0]!.attempts, 0);
}));

test("review fix: two hand reassignments can't give one member two chores", () => day(async (h, _notion, today) => {
  await h.drain();
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });
  const holders = live(h, today).filter((row) => row.status === "assigned" && row.memberId !== "m-f");
  const [first, second] = [holders[0]!, holders[1]!];
  const free = (await h.admin("GET", `/today/reassign-options?assignment=${first.id}`)).body.options[0].memberId;
  const results = await Promise.all([first, second].map((row) => h.admin("POST", "/today/reassign-slot", { assignmentId: row.id, expectedMemberId: row.memberId, memberId: free })));
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.equal(live(h, today).filter((row) => row.memberId === free && ["assigned", "replacement"].includes(row.status)).length, 1);
}));
test("review fix: a late replacement reply still names who was replaced", () => day(async (h, _notion, today) => {
  await h.drain();
  const leaving = live(h, today).find((row) => row.status === "assigned" && row.memberId !== "m-f")!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  // Discord is away while the pass is planned and Notion updates the retired row first.
  h.discord.state.ready = false;
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  assert.equal(h.test.rows<{ state: string }>("SELECT notion_state AS state FROM chores_assignments WHERE id=?", leaving.id)[0]!.state, "created");
  h.discord.state.ready = true;
  await h.drain();
  const reply = h.discord.state.sent.at(-1)!.body.content as string;
  const name = members.find((member) => member.id === leaving.memberId)!;
  if (/replaces/.test(reply)) assert.match(reply, new RegExp(`replaces ${name.firstName} ${name.lastName}`));
  else assert.match(reply, /^Unfilled: /);
}));test("race: a replacement whose member was hand-assigned a chore meanwhile leaves the slot unfilled, not with the absent holder", () => day(async (h, _notion, today) => {
  await h.drain();
  const rows = live(h, today).filter((row) => row.status === "assigned");
  const holderIds = new Set(rows.map((row) => row.memberId));
  // One holder leaves; exactly one checked-in member is free, so the pass must pick them.
  const leaving = rows.find((row) => attendance.present[today]!.some((p) => p.memberId === row.memberId))!;
  const free = attendance.present[today]!.map((p) => p.memberId).filter((id) => !holderIds.has(id));
  const taker = free[0]!;
  // Every other holder is checked in, so this is the only absent holder and the free member must be given its slot.
  attendance.present[today] = [...holderIds, taker].filter((id): id is string => Boolean(id) && id !== leaving.memberId)
    .map((memberId) => ({ memberId, meetingId: "meeting-1", firstCheckInAt: `${today}T19:05:00.000Z`, checkedOut: false }));
  const other = rows.find((row) => row.id !== leaving.id)!;
  const unfilledBefore = live(h, today).filter((row) => row.status === "unfilled").length;
  // As the pass's batch starts, an Admin hands the taker another holder's chore.
  h.state.fail = (sql) => {
    if (/^INSERT INTO chores_runs/.test(sql.trim())) {
      h.state.fail = undefined;
      h.test.run("UPDATE chores_assignments SET status='reassigned' WHERE id=?", other.id);
      h.test.run("INSERT INTO chores_assignments(installation_id,id,run_date,dry_run,chore_page_id,chore_name,slot,member_id,member_name,status,notion_state,created_ms,updated_ms) SELECT installation_id,'hand-1',run_date,dry_run,chore_page_id,chore_name,slot,?,'Test Student X','replacement','pending',updated_ms,updated_ms FROM chores_assignments WHERE id=?", taker, other.id);
    }
    return false;
  };
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  const after = live(h, today);
  assert.equal(after.find((row) => row.id === leaving.id)!.status, "reassigned", "the absent holder is taken off the slot");
  const slot = after.filter((row) => row.choreName === leaving.choreName && row.slot === leaving.slot && ["assigned", "replacement", "unfilled"].includes(row.status));
  assert.deepEqual(slot.map((row) => row.status), ["unfilled"]);
  assert.equal(after.filter((row) => row.memberId === taker && ["assigned", "replacement"].includes(row.status)).length, 1, "the taker keeps one chore");
  // The pass records what it actually left unfilled: this slot.
  const added = after.filter((row) => row.status === "unfilled").length - unfilledBefore;
  assert.equal(added, 1);
  assert.equal(h.test.rows<{ shortfall: number }>("SELECT shortfall FROM chores_runs WHERE run_date=? AND pass='reassign'", today)[0]!.shortfall, added);
}));

test("meeting mode: passes run at offsets from the meeting's start; no meeting, nothing runs", () => day(async (h, _notion, today) => {
  // A refused save changes nothing: the replacement must come after the assignment.
  const before = (await h.admin("GET", "/settings")).body;
  const refused = await h.admin("PUT", "/settings", { revision: before.revision, scheduleMode: "meeting", assignOffsetMinutes: 30, reassignOffsetMinutes: -30 });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.field, "reassignOffsetMinutes");
  assert.equal((await h.admin("PUT", "/settings", { revision: before.revision, scheduleMode: "meeting", assignOffsetMinutes: 721 })).status, 400);
  assert.equal((await h.admin("PUT", "/settings", { revision: before.revision, scheduleMode: "weekly" })).status, 400);
  // The meeting starts at 11:59 AM local: 12 hours before is held at midnight, so the assignment is due whenever this runs;
  // 12 hours after is held at 11:55 PM, so the replacement is not.
  const hours = Number(/GMT([+-]\d+)/.exec(new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" }).format(Date.parse(`${today}T12:00:00Z`)))?.[1] ?? 0);
  const startsAt = new Date(Date.parse(`${today}T11:59:00.000Z`) - hours * 3_600_000).toISOString();
  attendance.meetings = { [today]: [{ ...attendance.meetings[today]![0]!, startsAt }] };
  const saved = await h.admin("PUT", "/settings", { revision: before.revision, scheduleMode: "meeting", assignOffsetMinutes: -720, reassignOffsetMinutes: 720 });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.scheduleMode, "meeting");
  assert.equal(saved.body.assignOffsetMinutes, -720);
  assert.equal(saved.body.assignTime, "00:00", "the fixed times are kept for a switch back");
  await h.drain();
  const runs = h.test.rows<{ pass: string }>("SELECT pass FROM chores_runs WHERE run_date=?", today);
  assert.deepEqual(runs.map((run) => run.pass), ["assign"], "assigned, not yet replaced");
  const view = (await h.admin("GET", "/today")).body;
  assert.equal(view.assignTime, "00:00");
  assert.equal(view.reassignTime, "23:55");
  // Without a meeting nothing is due, and no skip is recorded, so a meeting added later still gets its passes.
  h.test.run("DELETE FROM chores_runs"); h.test.run("DELETE FROM chores_assignments"); h.test.run("DELETE FROM chores_crew");
  attendance.meetings = {};
  await h.drain();
  assert.equal(h.test.rows("SELECT 1 FROM chores_runs").length, 0);
}));

test("review fixes: the no-meeting card counts from the next meeting; the example counts from the day's first meeting", () => day(async (h, _notion, today) => {
  const { passTimes } = await import("../src/schedule.ts");
  const before = (await h.admin("GET", "/settings")).body;
  assert.equal((await h.admin("PUT", "/settings", { revision: before.revision, scheduleMode: "meeting", assignOffsetMinutes: -30, reassignOffsetMinutes: 30 })).status, 200);
  // No meeting today; tomorrow's starts at 18:00 UTC. The card names the time from tomorrow's meeting, not the fixed time.
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const startsAt = `${tomorrow}T18:00:00.000Z`;
  attendance.meetings = { [tomorrow]: [{ id: "meeting-2", title: "Test build session", startsAt, endsAt: `${tomorrow}T21:00:00.000Z`, required: true, audienceMode: "all", audienceLabelIds: [] }] };
  const view = (await h.admin("GET", "/today")).body;
  assert.equal(view.nextMeeting.startsAt, startsAt);
  const expected = passTimes({ scheduleMode: "meeting", assignTime: "00:00", reassignTime: "23:59", assignOffsetMinutes: -30, reassignOffsetMinutes: 30 }, [{ startsAt }], zone)!;
  assert.equal(view.assignTime, expected.assign);
  // Today's first meeting has started and a second is later today: the example uses tomorrow's, as the job counted from the first.
  const now = Date.now();
  const first = new Date(now - 60_000).toISOString(), second = new Date(now + 60_000).toISOString();
  if (localDate(now - 60_000, zone) === today && localDate(now + 60_000, zone) === today) {
    attendance.meetings[today] = [
      { id: "m-first", title: "Test morning session", startsAt: first, endsAt: second, required: true, audienceMode: "all", audienceLabelIds: [] },
      { id: "m-second", title: "Test evening session", startsAt: second, endsAt: second, required: true, audienceMode: "all", audienceLabelIds: [] },
    ];
    assert.equal((await h.admin("GET", "/settings")).body.nextMeeting.startsAt, startsAt);
  }
}));

test("the Schedule card's week preview lists the rest of this Monday-to-Sunday week, each day's first required meeting", () => day(async (h, _notion, today) => {
  const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const sunday = addDays(today, 6 - weekday), nextMonday = addDays(today, 7 - weekday);
  const meeting = (id: string, date: string, hour: string, required = true) => ({ id, title: `Test ${id}`, startsAt: `${date}T${hour}:00.000Z`, endsAt: `${date}T23:00:00.000Z`, required, audienceMode: "all", audienceLabelIds: [] });
  attendance.meetings = {
    [addDays(today, -1)]: [meeting("yesterday", addDays(today, -1), "18:00")],
    [today]: [meeting("late", today, "21:00"), meeting("early", today, "19:00"), meeting("optional", today, "17:00", false)],
    ...(sunday === today ? {} : { [sunday]: [meeting("sunday", sunday, "18:00")] }),
    [nextMonday]: [meeting("next-week", nextMonday, "18:00")],
  };
  const week = (await h.admin("GET", "/settings")).body.weekMeetings;
  const expected = today === sunday ? ["early"] : ["early", "sunday"];
  assert.deepEqual(week.map((row: { title: string }) => row.title), expected.map((id) => `Test ${id}`), "today's first required meeting and Sunday's; not yesterday, optional meetings or next week");
  assert.equal(week[0].date, today);
  attendance.available = false;
  assert.equal((await h.admin("GET", "/settings")).body.weekMeetings, null);
  attendance.available = true;
}));

test("kiosk: the check-in notice, Remind, Don't let them, Release, and every case that lets a member out", () => day(async (h, _notion, today) => {
  const { kioskCheckIn, kioskCheckOut, staleDoneMs } = await import("../src/kiosk.ts");
  await h.drain();
  const holder = live(h, today).find((row) => row.status === "assigned" && row.memberId)!;
  const context = (memberId: string) => ({ db: h.db as any, installationId: "primary", memberId, meeting: { id: "meeting-1", title: "Test build session", startsAt: `${today}T19:00:00.000Z`, endsAt: `${today}T22:00:00.000Z`, required: true }, occurredAt: new Date().toISOString(), localDate: today, timeZone: zone });
  const now = Date.now();
  h.test.run("INSERT INTO chores_sync(installation_id,stream,phase,next_due_ms,finished_ms) VALUES ('primary','done','idle',0,?) ON CONFLICT(installation_id,stream) DO UPDATE SET finished_ms=excluded.finished_ms", now);

  // Check-in: the notice names the chore; nothing for a member with no chore; nothing with the notice off.
  const notice = await kioskCheckIn(context(holder.memberId!));
  assert.equal(notice?.title, `Your chore today: ${holder.choreName}`);
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((row) => row.memberId === id && ["assigned", "replacement"].includes(row.status)));
  if (free) assert.equal(await kioskCheckIn(context(free)), undefined);
  h.test.run("UPDATE chores_settings SET kiosk_notice=0");
  assert.equal(await kioskCheckIn(context(holder.memberId!)), undefined);
  h.test.run("UPDATE chores_settings SET kiosk_notice=1");

  // The gate starts off: everyone checks out.
  assert.deepEqual(await kioskCheckOut(context(holder.memberId!), now), { outcome: "allow" });
  // Remind them.
  h.test.run("UPDATE chores_settings SET gate_mode='warn'");
  const warned = await kioskCheckOut(context(holder.memberId!), now);
  assert.equal(warned.outcome, "warn");
  // Don't let them: refused, logged once however often they scan, and shown on Today's chores with Release.
  h.test.run("UPDATE chores_settings SET gate_mode='block'");
  const blocked = await kioskCheckOut(context(holder.memberId!), now);
  assert.equal(blocked.outcome, "block");
  assert.deepEqual(blocked.outcome === "block" ? blocked.notice.lines : [], [holder.choreName, "Tick it Done in Notion, or ask a coach to release you. Then scan again."]);
  await kioskCheckOut(context(holder.memberId!), now + 1000);
  assert.equal(h.test.rows("SELECT 1 FROM chores_gate_events WHERE kind='blocked'").length, 1);
  assert.equal(h.test.rows<{ due: number }>("SELECT next_due_ms AS due FROM chores_sync WHERE stream='done'")[0]!.due, 0, "Done is due to be copied again now");
  let view = (await h.admin("GET", "/today")).body;
  const row = view.assignments.find((item: any) => item.id === holder.id);
  assert.equal(view.gateMode, "block");
  assert.equal(row.gate.blockedMs, now);
  assert.equal(row.canRelease, true);
  // Release: the next check-out goes through, and Release is gone.
  assert.equal((await h.admin("POST", "/today/release", { date: today, memberId: "m-unknown" })).status, 409);
  const released = await h.admin("POST", "/today/release", { date: today, memberId: holder.memberId });
  assert.equal(released.status, 200, released.text);
  assert.deepEqual(await kioskCheckOut(context(holder.memberId!), now), { outcome: "allow" });
  view = released.body;
  assert.equal(view.assignments.find((item: any) => item.id === holder.id).canRelease, false);
  assert.ok(view.assignments.find((item: any) => item.id === holder.id).gate.releasedMs);

  // Lets members out: no Chore log row to tick yet, Done, a stale Done copy.
  const other = live(h, today).find((item) => item.status === "assigned" && item.memberId && item.memberId !== holder.memberId)!;
  const page = h.test.rows<{ page: string | null }>("SELECT notion_page_id AS page FROM chores_assignments WHERE id=?", other.id)[0]!.page;
  h.test.run("UPDATE chores_assignments SET notion_page_id=NULL,notion_state='failed' WHERE id=?", other.id);
  assert.deepEqual(await kioskCheckOut(context(other.memberId!), now), { outcome: "allow" }, "no Chore log row to tick");
  h.test.run("UPDATE chores_assignments SET notion_page_id=?,notion_state='created' WHERE id=?", page ?? "d1000000-0000-4000-8000-00000000abcd", other.id);
  // A long chore name is shortened to fit its own 80-character line.
  h.test.run("UPDATE chores_assignments SET chore_name=? WHERE id=?", "Sweep and mop ".repeat(8), other.id);
  const long = await kioskCheckOut(context(other.memberId!), now);
  assert.equal(long.outcome, "block");
  assert.ok(long.outcome === "block" && long.notice.lines[0]!.endsWith("…") && long.notice.lines[0]!.length === 80, long.outcome === "block" ? long.notice.lines[0] : "");
  h.test.run("UPDATE chores_sync SET finished_ms=? WHERE stream='done'", now - staleDoneMs - 1);
  assert.deepEqual(await kioskCheckOut(context(other.memberId!), now), { outcome: "allow" }, "stale Done copy");
  h.test.run("UPDATE chores_sync SET finished_ms=? WHERE stream='done'", now);
  assert.equal((await kioskCheckOut(context(other.memberId!), now)).outcome, "block");
  h.test.run("UPDATE chores_assignments SET done=1 WHERE id=?", other.id);
  assert.deepEqual(await kioskCheckOut(context(other.memberId!), now), { outcome: "allow" }, "Done");
  h.test.run("UPDATE chores_settings SET gate_mode='off'");
  assert.equal((await h.admin("POST", "/today/release", { date: today, memberId: holder.memberId })).status, 409, "nothing to release while not blocking");
}));

test("Post updated list: a reply with today's chores as they stand, pinging only members no post mentioned yet", () => day(async (h, _notion, today) => {
  await h.drain();
  assert.equal(h.discord.state.sent.length, 1);
  const discordOf = (id: string | null) => members.find((member) => member.id === id)?.discordUserId ?? null;
  const before = (await h.admin("GET", "/today", undefined, "operator")).body;
  assert.equal(before.canPostList, true);
  assert.ok(before.listPreview.lines.every((line: any) => line.people.every((person: any) => !person.mention)), "everyone was pinged by the post");

  // A holder leaves; the replacement reply fails, so the replacement hasn't been pinged.
  const leaving = live(h, today).find((row) => row.status === "assigned" && discordOf(row.memberId))!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  const { DiscordError } = await import("./helpers/harness.ts");
  h.discord.state.fail = (method) => method === "POST" ? new DiscordError(403) : undefined;
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  h.discord.state.fail = undefined;
  assert.equal(h.test.rows<{ state: string }>("SELECT discord_state AS state FROM chores_runs WHERE pass='reassign'")[0]!.state, "failed");
  // Everyone the failed reply would have pinged (F, absent from the start, may have been replaced too).
  const expected = live(h, today).filter((row) => row.status === "replacement").map((row) => discordOf(row.memberId)).filter(Boolean).sort();

  const page = (await h.admin("GET", "/today", undefined, "operator")).body;
  const mentioned = page.listPreview.lines.flatMap((line: any) => line.people.filter((person: any) => person.mention));
  assert.equal(mentioned.length, expected.length, "the dialog marks only the new holder");

  h.settings({ enabled: false });
  assert.equal((await h.admin("POST", "/today/post-list", { date: today }, "operator")).body.code, "chores_off");
  h.settings({ enabled: true });
  assert.equal((await h.admin("POST", "/today/post-list", { date: "2000-01-01" }, "operator")).body.code, "stale");
  const asked = await h.admin("POST", "/today/post-list", { date: today }, "operator");
  assert.equal(asked.status, 200, asked.text);
  assert.deepEqual([asked.body.listPost.state, asked.body.canPostList], ["pending", false]);
  assert.equal((await h.admin("POST", "/today/post-list", { date: today }, "operator")).body.code, "already_posting", "one at a time");
  assert.equal(h.test.rows<{ detail: string }>("SELECT detail_json AS detail FROM chores_events WHERE kind='list.discord_pending'")[0]!.detail, JSON.stringify({ date: today }), "IDs and the date only");

  await h.drain();
  assert.equal(h.discord.state.sent.length, 2);
  const list = h.discord.state.sent[1]!.body;
  assert.match(list.content, /^\*\*Chores – .+ \(updated\)\*\*\n/);
  assert.equal(list.message_reference.message_id, h.discord.state.sent[0]!.id, "a reply to the post");
  assert.deepEqual([...list.allowed_mentions.users].sort(), expected);
  assert.doesNotMatch(list.content, new RegExp(discordOf(leaving.memberId)!), "the member who left is not on the list");
  const after = (await h.admin("GET", "/today", undefined, "operator")).body;
  assert.equal(after.listPost.state, "sent");
  assert.equal(after.canPostList, true);
  assert.ok(after.listPreview.lines.every((line: any) => line.people.every((person: any) => !person.mention)), "nobody left to ping");

  // Again: the same list, pinging no one.
  assert.equal((await h.admin("POST", "/today/post-list", { date: today }, "operator")).status, 200);
  await h.drain();
  assert.deepEqual(h.discord.state.sent[2]!.body.allowed_mentions.users, []);

  // An unclear send counts as pinged and is never resent on its own.
  h.discord.state.fail = (method) => method === "POST" ? new DiscordError(undefined) : undefined;
  assert.equal((await h.admin("POST", "/today/post-list", { date: today }, "operator")).status, 200);
  await h.drain();
  h.discord.state.fail = undefined;
  await h.drain();
  assert.equal(h.discord.state.sent.length, 3);
  assert.equal((await h.admin("GET", "/today")).body.listPost.state, "uncertain");
}));

test("Post updated list waits for the post: refused before it is sent, and without a channel", () => day(async (h, _notion, today) => {
  h.discord.state.ready = false;
  await h.drain();
  assert.equal((await h.admin("GET", "/today")).body.canPostList, false);
  assert.equal((await h.admin("POST", "/today/post-list", { date: today })).body.code, "not_posted");
  h.test.run("UPDATE chores_settings SET discord_channel_id=NULL");
  assert.equal((await h.admin("POST", "/today/post-list", { date: today })).body.code, "no_channel");
}));

test("Reshuffle chores: chores not Done move to checked-in members, old log rows are trashed, Discord gets the updated list", () => day(async (h, notion, today) => {
  await h.drain();
  const before = live(h, today).filter((row) => row.status === "assigned");
  assert.equal(before.length, 4);
  const doneRow = before[0]!;
  h.test.run("UPDATE chores_assignments SET done=1 WHERE id=?", doneRow.id);
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });
  const free = members.map((member) => member.id).filter((id) => !before.some((row) => row.memberId === id));
  const page = (await h.admin("GET", "/today", undefined, "operator")).body;
  assert.equal(page.canReshuffle, true);
  assert.deepEqual(page.reshuffle, { notDone: 3, done: 1, free: 2 });

  h.settings({ enabled: false });
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today }, "operator")).body.code, "chores_off");
  h.settings({ enabled: true });
  // A stale Done copy refuses: a chore just ticked Done must not be handed to someone else.
  h.test.run("UPDATE chores_sync SET finished_ms=0 WHERE stream='done'");
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today }, "operator")).body.code, "done_stale");
  h.test.run("UPDATE chores_sync SET finished_ms=? WHERE stream='done'", Date.now());
  // One holder ticks Done in Notion after the last copy: their row is reshuffled here, but the page stays, Done.
  const late = before.find((row) => row.id !== doneRow.id)!;
  notion.pages.get(late.notionPageId!).properties.Done = { id: "done", type: "checkbox", checkbox: true };
  const result = await h.admin("POST", "/today/reshuffle", { date: today }, "operator");
  assert.equal(result.status, 200, result.text);
  const { changed, unfilled, kept } = result.body.reshuffled;
  assert.equal(kept, 1);
  assert.ok(changed >= 2, `the two members without a chore take one each (changed ${changed})`);
  const beforeIds = new Set(before.map((row) => row.id));
  const fresh = () => live(h, today).filter((row) => !beforeIds.has(row.id));
  assert.equal(changed, fresh().length, "the count is what the batch made");
  assert.ok(fresh().every((row) => row.status === "assigned"), "new holders are plain Assigned rows");
  assert.equal(unfilled, 0);

  const rows = live(h, today);
  assert.equal(rows.find((row) => row.id === doneRow.id)!.status, "assigned", "the Done chore keeps its holder");
  const retired = h.test.rows<{ id: string; notionPageId: string; retiredBy: string }>("SELECT id,notion_page_id AS notionPageId,retired_by AS retiredBy FROM chores_assignments WHERE status='reassigned'");
  assert.equal(retired.length, changed);
  assert.ok(retired.every((row) => row.retiredBy === "reshuffle"));
  const holders = rows.filter((row) => row.status === "assigned" || row.status === "replacement");
  assert.equal(holders.length, 4);
  assert.equal(new Set(holders.map((row) => row.memberId)).size, 4, "nobody has two chores");
  assert.ok(free.every((id) => holders.some((row) => row.memberId === id)), "members without a chore went first");

  await h.drain();
  const lateRetired = retired.some((row) => row.id === late.id);
  assert.ok(retired.filter((row) => row.id !== late.id).every((row) => notion.pages.get(row.notionPageId).in_trash === true), "old Chore log rows are in Notion's trash");
  if (lateRetired) {
    assert.notEqual(notion.pages.get(late.notionPageId!).in_trash, true, "a page ticked Done is kept");
    assert.equal(h.test.rows<{ done: number }>("SELECT done FROM chores_assignments WHERE id=?", late.id)[0]!.done, 1);
  }
  assert.equal(logRows(notion).length, 4 + (lateRetired ? 1 : 0), "the log shows today's holders, and the Done page kept");
  assert.equal(h.test.rows("SELECT 1 FROM chores_assignments WHERE status='reassigned'").length, lateRetired ? 1 : 0, "dropped rows are gone once their pages are trashed");
  assert.ok(live(h, today).every((row) => row.status === "reassigned" || row.notionState === "created"));
  // One updated list, a reply to the post, pinging exactly the holders whose chore changed.
  assert.equal(h.discord.state.sent.length, 2);
  const list = h.discord.state.sent[1]!.body;
  assert.match(list.content, /\(updated\)/);
  assert.equal(list.message_reference.message_id, h.discord.state.sent[0]!.id);
  const moved = fresh().map((row) => members.find((member) => member.id === row.memberId)!.discordUserId).filter(Boolean).sort();
  assert.deepEqual([...list.allowed_mentions.users].sort(), moved);
  // Reshuffled-away holdings don't count as chore days.
  const { daysAssigned } = await import("../src/run.ts");
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const counted = await daysAssigned(h.db as any, { date: tomorrow, seasonStart: null });
  assert.equal([...counted.values()].reduce((sum, value) => sum + value, 0), 4);

  h.test.run("UPDATE chores_assignments SET done=1 WHERE status IN ('assigned','replacement')");
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today }, "operator")).body.code, "nothing_to_reshuffle");
}));

test("review fixes: a reshuffle before the post still announces the new holders; a Done row with no member stays; a stuck list send expires", () => day(async (h, _notion, today) => {
  // Discord away: the post waits. Notion writes and the Done copy still run.
  h.discord.state.ready = false;
  await h.drain();
  assert.equal(h.test.rows<{ state: string }>("SELECT discord_state AS state FROM chores_runs WHERE pass='assign'")[0]!.state, "pending");
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });
  // A Done chore whose member left the roster: it stays put.
  const orphan = live(h, today).find((row) => row.status === "assigned")!;
  h.test.run("UPDATE chores_assignments SET done=1,member_id=NULL WHERE id=?", orphan.id);
  const result = await h.admin("POST", "/today/reshuffle", { date: today }, "operator");
  assert.equal(result.status, 200, result.text);
  assert.equal(result.body.reshuffled.kept, 1);
  assert.equal(h.test.rows<{ status: string }>("SELECT status FROM chores_assignments WHERE id=?", orphan.id)[0]!.status, "assigned");
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_pending'").length, 1, "the list is queued behind the post");
  h.discord.state.ready = true;
  await h.drain();
  assert.equal(h.discord.state.sent.length, 2, "the post, then the updated list");
  assert.match(h.discord.state.sent[1]!.body.content, /\(updated\)/);
  assert.equal(h.discord.state.sent[1]!.body.message_reference.message_id, h.discord.state.sent[0]!.id);

  // A list claimed and never finished stops blocking after 10 minutes, and is never resent.
  const { step } = await import("../src/job.ts");
  h.test.run("INSERT INTO chores_events(installation_id,id,kind,run_date,detail_json,created_ms) VALUES ('primary',?,'list.discord_sending',?,?,?)", crypto.randomUUID(), today, JSON.stringify({ date: today, sentMs: Date.now() - 11 * 60_000 }), Date.now());
  assert.equal((await h.admin("GET", "/today")).body.canPostList, false);
  await step(h.db as any, h.services() as any, Date.now());
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_sending'").length, 0);
  assert.equal((await h.admin("GET", "/today")).body.canPostList, true);
  assert.equal(h.discord.state.sent.length, 2);
}));

test("Reshuffle starts fresh: an earlier replacement's Reassigned row and Replacement row go, everyone is Assigned", () => day(async (h, notion, today) => {
  await h.drain();
  // A holder leaves and the replacement pass replaces them: a Reassigned row (Status updated in Notion) and a Replacement row.
  const leaving = live(h, today).find((row) => row.status === "assigned")!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  const old = h.test.rows<{ id: string; notionPageId: string }>("SELECT id,notion_page_id AS notionPageId FROM chores_assignments WHERE status='reassigned'");
  assert.ok(old.length >= 1, "the replacement pass left Reassigned rows");
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });

  const result = await h.admin("POST", "/today/reshuffle", { date: today }, "operator");
  assert.equal(result.status, 200, result.text);
  assert.ok(result.body.assignments.every((row: { status: string }) => row.status === "assigned" || row.status === "unfilled"), "Today's chores shows no Reassigned or Replacement rows");
  assert.ok(result.body.assignments.every((row: { replaces: string | null }) => row.replaces === null));
  await h.drain();
  assert.ok(old.every((row) => notion.pages.get(row.notionPageId).in_trash === true), "the earlier Reassigned pages are trashed");
  assert.equal(h.test.rows("SELECT 1 FROM chores_assignments WHERE status IN ('reassigned','replacement')").length, 0, "nothing of the old assignments is left");
  assert.ok(logRows(notion).every((row: any) => row.properties.Status.select.id === "stat-0"), "the Chore log shows only Assigned rows");
  const report = h.test.rows<{ status: string }>("SELECT status FROM chores_assignments WHERE retired_by IS NULL");
  assert.ok(report.every((row) => row.status === "assigned" || row.status === "unfilled"));
}));

test("kiosk: before reminding or refusing, check-out reads the Chore log row; Done there lets the member out at once", () => day(async (h, notion, today) => {
  const { kioskCheckOut, liveDoneMs } = await import("../src/kiosk.ts");
  await h.drain();
  const holder = live(h, today).find((row) => row.status === "assigned" && row.memberId)!;
  const pageId = h.test.rows<{ page: string }>("SELECT notion_page_id AS page FROM chores_assignments WHERE id=?", holder.id)[0]!.page;
  let reads = 0;
  const reader = { page: async (binding: string, id: string) => { reads++; return h.services().notion.page(binding, id); } };
  const context = (extra: object = { notion: reader }) => ({ db: h.db as any, installationId: "primary", memberId: holder.memberId!, meeting: { id: "meeting-1", title: "Test build session", startsAt: `${today}T19:00:00.000Z`, endsAt: `${today}T22:00:00.000Z`, required: true }, occurredAt: new Date().toISOString(), localDate: today, timeZone: zone, ...extra });
  const now = Date.now();
  h.test.run("INSERT INTO chores_sync(installation_id,stream,phase,next_due_ms,finished_ms) VALUES ('primary','done','idle',0,?) ON CONFLICT(installation_id,stream) DO UPDATE SET finished_ms=excluded.finished_ms", now);
  h.test.run("UPDATE chores_settings SET gate_mode='block'");

  // Not ticked in Notion: refused, after one read.
  assert.equal((await kioskCheckOut(context(), now)).outcome, "block");
  assert.equal(reads, 1);
  // Ticked a moment ago, before the Done copy ran: out on this scan, thanked, and Done copied here.
  notion.pages.get(pageId).properties.Done = { id: "done", type: "checkbox", checkbox: true };
  assert.deepEqual(await kioskCheckOut(context(), now), { outcome: "warn", notice: { title: "Chore done, thanks!", lines: [`${holder.choreName} is ticked Done.`] } });
  assert.deepEqual(h.test.rows("SELECT done,done_synced_ms AS synced FROM chores_assignments WHERE id=?", holder.id)[0], { done: 1, synced: now });
  // Done is now known: the next scan lets them out without asking Notion.
  assert.deepEqual(await kioskCheckOut(context(), now), { outcome: "allow" });
  assert.equal(reads, 2);

  // The same with Remind them.
  h.test.run("UPDATE chores_assignments SET done=0 WHERE id=?", holder.id);
  h.test.run("UPDATE chores_settings SET gate_mode='warn'");
  assert.equal((await kioskCheckOut(context(), now)).notice?.title, "Chore done, thanks!");
  notion.pages.get(pageId).properties.Done = { id: "done", type: "checkbox", checkbox: false };
  h.test.run("UPDATE chores_assignments SET done=0 WHERE id=?", holder.id);
  assert.equal((await kioskCheckOut(context(), now)).notice?.title, "Your chore isn't marked Done");

  // Unknown counts as not Done, as before: no reader (an older Core), a failing read, or a slow one.
  h.test.run("UPDATE chores_settings SET gate_mode='block'");
  notion.pages.get(pageId).properties.Done = { id: "done", type: "checkbox", checkbox: true };
  assert.equal((await kioskCheckOut(context({}), now)).outcome, "block");
  assert.equal((await kioskCheckOut(context({ notion: { page: async () => { throw new Error("Notion is down"); } } }), now)).outcome, "block");
  const started = Date.now();
  assert.equal((await kioskCheckOut(context({ notion: { page: () => new Promise(() => undefined) } }), now)).outcome, "block");
  assert.ok(Date.now() - started < liveDoneMs + 400, "gives up after liveDoneMs");
  // A trashed row doesn't count.
  notion.pages.get(pageId).in_trash = true;
  assert.equal((await kioskCheckOut(context(), now)).outcome, "block");
  assert.equal(h.test.rows<{ done: number }>("SELECT done FROM chores_assignments WHERE id=?", holder.id)[0]!.done, 0);
}));

test("Missed: after its day an unticked chore says Missed in the Chore log, and a late tick puts it back", () => day(async (h, notion, today) => {
  await h.drain();
  const yesterday = (() => { const at = new Date(`${today}T12:00:00Z`); at.setUTCDate(at.getUTCDate() - 1); return at.toISOString().slice(0, 10); })();
  const rows = live(h, today);
  const [ticked, missed, deleted, old] = rows;
  const status = (row: { id: string }) => notion.pages.get(h.test.rows<{ page: string }>("SELECT notion_page_id AS page FROM chores_assignments WHERE id=?", row.id)[0]!.page)?.properties.Status.select.id;
  const missedState = (row: { id: string }) => h.test.rows<{ missed: string | null }>("SELECT missed FROM chores_assignments WHERE id=?", row.id)[0]!.missed;

  // Today's chores are never marked, Done or not.
  assert.equal(await h.drain(), 0);
  assert.ok(rows.every((row) => status(row) === "stat-0" && missedState(row) === null));

  // The day ends: the ticked chore stays Assigned, the others say Missed; one deleted in Notion fails alone, and a chore
  // older than 30 days is left as it is.
  h.test.run("UPDATE chores_assignments SET run_date=?", yesterday);
  h.test.run("UPDATE chores_assignments SET done=1 WHERE id=?", ticked!.id);
  h.test.run("UPDATE chores_assignments SET run_date='2000-01-01' WHERE id=?", old!.id);
  notion.pages.delete(live(h, yesterday).find((row) => row.id === deleted!.id)!.notionPageId!);
  // The missing row ends each run's Missed work and is given up on its third try, in a later run.
  await h.drain();
  assert.equal(missedState(deleted!), null);
  await h.drain();
  await h.drain();
  await h.drain();
  assert.equal(status(ticked!), "stat-0");
  assert.equal(missedState(ticked!), null);
  assert.equal(status(missed!), "stat-3", "Missed");
  assert.equal(missedState(missed!), "marked");
  assert.equal(missedState(deleted!), "failed");
  assert.equal(h.test.rows<{ code: string | null }>("SELECT rejection_code AS code FROM chores_notion")[0]!.code, null, "one deleted row doesn't stop Chores");
  assert.equal(status(old!), "stat-0");
  assert.equal(missedState(old!), null);
  assert.equal(await h.drain(), 0, "nothing is written twice");

  // Ticked late: Done is copied, credit counts, and Status goes back to what it was.
  const page = notion.pages.get(h.test.rows<{ page: string }>("SELECT notion_page_id AS page FROM chores_assignments WHERE id=?", missed!.id)[0]!.page);
  page.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  page.last_edited_time = new Date(Date.now() + 1000).toISOString();
  for (let index = 0; index < 8 && await step(h.db, h.services() as any, Date.now() + 11 * 60_000) === "worked"; index++);
  assert.equal(h.test.rows<{ done: number }>("SELECT done FROM chores_assignments WHERE id=?", missed!.id)[0]!.done, 1);
  assert.equal(status(missed!), "stat-0");
  assert.equal(missedState(missed!), null);
}));

test("Missed: verified before 1.6.0, nothing is marked until the Status column has a Missed option, and Admins are told", () => day(async (h, notion, today) => {
  await h.drain();
  const schema = JSON.parse(h.test.rows<{ json: string }>("SELECT schema_json AS json FROM chores_notion")[0]!.json);
  schema.log.properties.status.options = schema.log.properties.status.options.filter((option: { name: string }) => option.name !== "Missed");
  h.test.run("UPDATE chores_notion SET schema_json=?", JSON.stringify(schema));
  h.test.run("UPDATE chores_assignments SET run_date=date(?, '-1 day')", today);
  assert.equal(await h.drain(), 0);
  assert.ok(logRows(notion).every((row: any) => row.properties.Status.select.id === "stat-0"));
  assert.equal((await h.admin("GET", "/today", undefined, "operator")).body.missedOptionMissing, true);
  const setup = await h.setup("GET", "/status");
  assert.equal(setup.body.problem, "missed_option_missing");
  // Verifying again picks the option up, and the past day is marked.
  assert.equal((await h.setup("POST", "/verify", {})).status, 200);
  assert.equal((await h.admin("GET", "/today", undefined, "operator")).body.missedOptionMissing, false);
  await h.drain();
  assert.ok(logRows(notion).every((row: any) => row.properties.Status.select.id === "stat-3"));
}));

test("Refresh from Notion reads the Chores database at once, so a chore just switched Active is used straight away", () => day(async (h, notion) => {
  await h.drain();
  const before = (await h.admin("GET", "/settings")).body.catalog;
  assert.equal(before.activeChores, 3);
  assert.equal(before.failed, false);
  notion.rows.get(ids.choresSource)!.find((row: any) => row.id === "d0000000-0000-4000-8000-000000000004").properties.Active.checkbox = true;
  assert.equal(h.test.rows("SELECT 1 FROM chores_catalog WHERE active=1").length, 3, "the job's copy waits for its next read");
  const reply = await h.admin("POST", "/catalog/refresh", {});
  assert.equal(reply.status, 200);
  assert.deepEqual([reply.body.result, reply.body.catalog.activeChores, reply.body.catalog.failed], ["read", 4, false]);
  assert.equal((await h.admin("GET", "/settings")).body.catalog.activeChores, 4);
  assert.equal((await h.admin("GET", "/catalog/refresh")).status === 200, false, "POST only");
}));
