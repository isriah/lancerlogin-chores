// A chores day end to end through the routes and the job: settings, the assignment pass, Chore log rows, the Discord post,
// the replacement pass, a hand reassignment, the Done copy and Preview chores. Core's projections are stand-in fixtures; Notion and
// Discord are stubs. Every member is synthetic ("Test Student A", @example.test).
import "./helpers/sdk-hooks.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/harness.ts";
import { choreRow, choresSource, ids, notionResponse, personA, personB, seed, stubNotion } from "./helpers/notion-stub.ts";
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
    seed(notion, ids.choresSource, structuredClone(chores)); // a copy: tests change rows in Notion
    await h.connect();
    h.settings({ enabled: true });
    // Due all day long, wherever the clock is, except in the first minute after local midnight.
    h.test.run("UPDATE chores_settings SET assign_time='00:00',reassign_time='23:59',discord_channel_id='910000000000000001' WHERE installation_id='primary'");
    await run(h, notion, today);
  } finally { notion.restore(); }
}


const live = (h: ReturnType<typeof createHarness>, today: string) =>
  h.test.rows<{ id: string; choreId: string; choreName: string; slot: number; memberId: string | null; status: string; notionState: string; notionPageId: string | null; done: number }>(
    "SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,status,notion_state AS notionState,notion_page_id AS notionPageId,done FROM chores_assignments WHERE run_date=? ORDER BY chore_name,slot,created_ms", today);
const logRows = (notion: ReturnType<typeof stubNotion>) => notion.rows.get(ids.logSource)!.filter((row: any) => !row.in_trash);
const titleOf = (row: any) => row.properties.Name.title.map((part: any) => part.text?.content ?? part.plain_text).join("");
/** The day's shared Chore log rows as Chores keeps them. */
const logOf = (h: ReturnType<typeof createHarness>, date: string) =>
  h.test.rows<{ choreId: string; choreName: string; pageId: string | null; url: string | null; state: string; rev: number; synced: number; done: number; missed: string | null }>(
    "SELECT chore_page_id AS choreId,chore_name AS choreName,notion_page_id AS pageId,notion_url AS url,notion_state AS state,people_rev AS rev,people_synced_rev AS synced,done,missed FROM chores_log_rows WHERE run_date=? ORDER BY chore_name", date);
const personOf = (page: any) => ((page?.properties?.Person?.people ?? []) as { id: string }[]).map((user) => user.id).sort();
/** A synthetic Notion account per member. */
const accountOf = (memberId: string | null) => `c0000000-0000-4000-8000-0000000001${String(members.findIndex((member) => member.id === memberId) + 1).padStart(2, "0")}`;
/** Every member matched to a Notion account through Core's people matching, except those named. */
const matchAll = (...except: string[]) => {
  peopleAccounts.rows = members.filter((member) => !except.includes(member.id)).map((member) => ({ memberId: member.id, externalId: member.externalId, name: `${member.firstName} ${member.lastName}`, notionUserId: accountOf(member.id), matched: true }));
};
/** Every member checked in. */
const everyoneHere = (today: string) => { attendance.present[today] = members.map((member) => ({ memberId: member.id, meetingId: "meeting-1", firstCheckInAt: `${today}T19:05:00.000Z`, checkedOut: false })); };
/** Every member with a Discord account linked. */
const discordAll = () => { roster.members = members.map((member, index) => ({ ...member, discordUserId: `93000000000000010${index}` })); };
const discordOf = (memberId: string | null) => roster.members.find((member) => member.id === memberId)?.discordUserId ?? null;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Run the job as if `minutes` from now, until it has nothing left. */
const later = async (h: ReturnType<typeof createHarness>, minutes: number) => { for (let index = 0; index < 20 && await step(h.db, h.services() as any, Date.now() + minutes * 60_000) === "worked"; index++); };
/** Run the job until today's assignment pass is planned, and no further. */
const planOnly = async (h: ReturnType<typeof createHarness>) => { for (let index = 0; index < 6 && !h.test.rows("SELECT 1 FROM chores_runs WHERE pass='assign'").length; index++) await h.job(); };
/**
 * Make today an old-layout day, as if the assignment pass had run on 1.6 before the update: one Chore log row per person,
 * and the Status options that installation had verified. Rows are not written yet.
 */
async function oldLayout(h: ReturnType<typeof createHarness>) {
  await planOnly(h);
  h.test.run("UPDATE chores_runs SET log_layout='person'");
  h.test.run("UPDATE chores_assignments SET notion_state='pending' WHERE status IN ('assigned','replacement')");
  h.test.run("DELETE FROM chores_log_rows");
  const schema = JSON.parse(h.test.rows<{ json: string }>("SELECT schema_json AS json FROM chores_notion")[0]!.json);
  schema.log.properties.status.options = [{ id: "stat-0", name: "Assigned" }, { id: "stat-1", name: "Replacement" }, { id: "stat-2", name: "Reassigned (not checked in)" }, { id: "stat-3", name: "Missed" }];
  h.test.run("UPDATE chores_notion SET schema_json=?", JSON.stringify(schema));
}
const kioskContext = (h: ReturnType<typeof createHarness>, today: string, memberId: string, extra: object = {}) => ({ db: h.db as any, installationId: "primary", memberId, meeting: { id: "meeting-1", title: "Test build session", startsAt: `${today}T19:00:00.000Z`, endsAt: `${today}T22:00:00.000Z`, required: true }, occurredAt: new Date().toISOString(), localDate: today, timeZone: zone, ...extra });
const doneFresh = (h: ReturnType<typeof createHarness>, now = Date.now()) => h.test.run("INSERT INTO chores_sync(installation_id,stream,phase,next_due_ms,finished_ms) VALUES ('primary','done','idle',0,?) ON CONFLICT(installation_id,stream) DO UPDATE SET finished_ms=excluded.finished_ms", now);
const text = (content: string, link?: string) => ({ type: "text", text: { content, link: link ? { url: link } : null }, plain_text: content, href: link ?? null, annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: "default" } });
const plain = (content: string, link?: string) => ({ type: "text", text: { content, ...(link ? { link: { url: link } } : {}) }, annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: "default" } });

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


test("a day: one Chore log row per chore with everyone on it, titled by the chore; the post goes out at once and its links are edited in", () => day(async (h, notion, today) => {
  matchAll();
  await h.drain();
  const rows = live(h, today);
  assert.equal(rows.length, 4, "Classroom needs two, the others one; the inactive chore is left out");
  assert.ok(rows.every((row) => row.status === "assigned" && row.notionState === "skipped" && !row.notionPageId), "no holder has a row of their own");
  assert.equal(new Set(rows.map((row) => row.memberId)).size, 4, "nobody has two chores");
  const pages = logRows(notion);
  assert.deepEqual(pages.map(titleOf).sort(), ["Classroom", "Sweep pit", "Whiteboards"], "one row per chore, titled just by the chore");
  for (const page of pages) {
    assert.deepEqual(personOf(page), rows.filter((row) => row.choreName === titleOf(page)).map((row) => accountOf(row.memberId)).sort(), "everyone holding it in Person");
    assert.deepEqual([page.properties.Status.select.id, page.properties.Date.date.start, page.properties.Chore.relation.length], ["stat-0", today, 1]);
  }
  assert.equal(personOf(pages.find((page: any) => titleOf(page) === "Classroom")).length, 2, "the chore needing two has one row with both");
  assert.deepEqual(logOf(h, today).map((row) => [row.state, row.synced === row.rev]), [["created", true], ["created", true], ["created", true]]);

  // One post, at once, pinging exactly the assigned members who have Discord. The rows didn't exist yet: no links.
  assert.equal(h.discord.state.sent.length, 1);
  const post = h.discord.state.sent[0]!;
  assert.match(post.body.content, /^\*\*Chores – /);
  assert.doesNotMatch(post.body.content, /\]\(<|Updated/);
  assert.deepEqual([...post.body.allowed_mentions.users].sort(), rows.map((row) => discordOf(row.memberId)).filter(Boolean).sort());
  assert.deepEqual(post.body.allowed_mentions.parse, []);
  // Once every row is written, one edit links each chore to its Chore log row: no new message, nobody pinged, an Updated line.
  assert.equal(h.discord.state.edits.length, 1);
  const edit = h.discord.state.edits[0]!;
  assert.equal(edit.messageId, post.id);
  for (const row of logOf(h, today)) assert.ok(edit.body.content.includes(`[${row.choreName}](<${row.url}>)`), `${row.choreName} links to its row`);
  assert.ok(logOf(h, today).every((row) => row.url?.startsWith("https://app.notion.com/p/")));
  assert.doesNotMatch(edit.body.content, /notion\.so\/d0000000/, "not the Chores database page any more");
  assert.match(edit.body.content, /\nUpdated \d{1,2}:\d{2} [AP]M$/);
  assert.deepEqual(edit.body.allowed_mentions, { parse: [], users: [] });
  const unlinked = edit.body.content.split("\n").slice(0, -1).join("\n").replace(/\[([^\]]+)\]\(<[^>]+>\)/g, "$1");
  assert.equal(unlinked, post.body.content, "the same list, linked");
  await h.drain();
  assert.equal(h.discord.state.edits.length, 1, "nothing changed, nothing edited");

  // Today's chores shows the post as it stands, linked, and when it was updated. Post updated list is gone.
  const page = (await h.admin("GET", "/today", undefined, "operator")).body;
  assert.equal(page.preview.reply, null);
  assert.ok(page.preview.updatedAtMs);
  assert.ok(page.preview.lines.every((line: any) => line.url?.startsWith("https://app.notion.com/p/")));
  assert.deepEqual(page.assign.notion, { written: 3, total: 3, failed: 0, uncertain: 0 });
  assert.equal("canPostList" in page || "listPreview" in page, false);
  assert.equal((await h.admin("POST", "/today/post-list", { date: today }, "operator")).status, 404);
}));

test("a replacement and a hand reassignment change Person on the same row, edit the post and ping only the new holder", () => day(async (h, notion, today) => {
  matchAll(); discordAll(); everyoneHere(today);
  await h.drain();
  const before = logOf(h, today);
  const rows = live(h, today);
  const free = members.map((member) => member.id).filter((id) => !rows.some((row) => row.memberId === id));
  assert.equal(free.length, 2);
  const post = h.discord.state.sent[0]!;

  // A Classroom holder goes home; the replacement pass gives their place to a free member.
  const leaving = rows.find((row) => row.choreName === "Classroom")!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  let after = live(h, today);
  assert.equal(after.find((row) => row.id === leaving.id)!.status, "reassigned", "the history keeps who was replaced");
  const taker = after.find((row) => row.status === "replacement")!;
  assert.equal(taker.choreName, "Classroom");
  assert.ok(free.includes(taker.memberId!));
  assert.deepEqual(logOf(h, today).map((row) => row.pageId), before.map((row) => row.pageId), "the same rows");
  assert.equal(logRows(notion).length, 3, "no row added, none trashed");
  assert.ok(!notion.calls.some((call) => call.method === "PATCH" && call.body?.in_trash), "nothing trashed");
  const classroom = notion.pages.get(logOf(h, today).find((row) => row.choreName === "Classroom")!.pageId);
  assert.deepEqual(personOf(classroom), after.filter((row) => row.choreName === "Classroom" && row.status !== "reassigned").map((row) => accountOf(row.memberId)).sort(), "the old holder off Person, the new one on");
  assert.equal(classroom.properties.Status.select.id, "stat-0", "still Assigned: no Replacement or Reassigned");
  // Discord: the post edited to show who has each chore now, then a reply with only the new holder's mention.
  const edit = h.discord.state.edits.at(-1)!;
  assert.equal(edit.messageId, post.id);
  assert.ok(edit.body.content.includes(`<@${discordOf(taker.memberId)}>`));
  assert.ok(!edit.body.content.includes(`<@${discordOf(leaving.memberId)}>`), "the member who left is off the post");
  assert.doesNotMatch(edit.body.content, /replac/i);
  assert.match(edit.body.content, /\nUpdated \d{1,2}:\d{2} [AP]M$/);
  assert.equal(h.discord.state.sent.length, 2);
  const reply = h.discord.state.sent[1]!.body;
  assert.equal(reply.content, `<@${discordOf(taker.memberId)}>`, "mentions only, no other text");
  assert.deepEqual(reply.allowed_mentions, { parse: [], users: [discordOf(taker.memberId)] });
  assert.equal(reply.message_reference.message_id, post.id, "a reply to the post");
  // LancerLogin still says who was replaced.
  const view = (await h.admin("GET", "/today")).body;
  assert.equal(view.assignments.find((row: any) => row.id === taker.id).replaces, `Test Student ${leaving.memberId!.slice(2).toUpperCase()}`);
  assert.equal(view.preview.reply, null);

  // A hand reassignment: the same row, the post edited, a reply pinging only the member who took it.
  const other = free.find((id) => id !== taker.memberId)!;
  const target = after.find((row) => row.status === "assigned" && row.choreName !== "Classroom")!;
  const moved = await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: other }, "operator");
  assert.equal(moved.status, 200, moved.text);
  await h.drain();
  const row = logOf(h, today).find((item) => item.choreName === target.choreName)!;
  assert.equal(row.pageId, before.find((item) => item.choreName === target.choreName)!.pageId);
  assert.deepEqual(personOf(notion.pages.get(row.pageId)), [accountOf(other)]);
  assert.equal(h.discord.state.sent.length, 3);
  assert.equal(h.discord.state.sent[2]!.body.content, `<@${discordOf(other)}>`);
  assert.ok(h.discord.state.edits.at(-1)!.body.content.includes(`<@${discordOf(other)}>`));
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind LIKE 'reassign.slot.discord%'").length, 0, "no reply naming who replaced whom");

  // Someone new without a Discord account: the post is edited, and no reply is sent.
  roster.members = roster.members.map((member) => member.id === target.memberId ? { ...member, discordUserId: null } : member);
  after = live(h, today);
  const back = after.find((item) => item.memberId === other && item.status === "replacement")!;
  assert.equal((await h.admin("POST", "/today/reassign-slot", { assignmentId: back.id, expectedMemberId: other, memberId: target.memberId }, "operator")).status, 200);
  const edits = h.discord.state.edits.length;
  await h.drain();
  assert.equal(h.discord.state.sent.length, 3, "nobody new to ping");
  assert.equal(h.discord.state.edits.length, edits + 1);
  assert.deepEqual(personOf(notion.pages.get(row.pageId)), [accountOf(target.memberId)]);
}));

test("when the post is gone, a change goes out as a reply with the whole list, pinging only the new holder", () => day(async (h, _notion, today) => {
  matchAll(); discordAll(); everyoneHere(today);
  await h.drain();
  const post = h.discord.state.sent[0]!;
  h.discord.state.deleted.add(post.id);
  const leaving = live(h, today)[0]!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  const taker = live(h, today).find((row) => row.status === "replacement")!;
  assert.equal(h.discord.state.sent.length, 2);
  const reply = h.discord.state.sent[1]!.body;
  assert.match(reply.content, /^\*\*Chores – .+ \(updated\)\*\*\n/);
  assert.deepEqual(reply.allowed_mentions.users, [discordOf(taker.memberId)]);
  assert.ok(!reply.content.includes(discordOf(leaving.memberId)!), "the member who left is not on the list");
  assert.ok(reply.content.includes(`[${taker.choreName}](<https://app.notion.com/p/`), "linked to its Chore log row");
  assert.equal(h.test.rows<{ gone: number }>("SELECT post_gone AS gone FROM chores_runs WHERE pass='assign'")[0]!.gone, 1);
  // The next change goes the same way, without trying the post again.
  const patches = h.discord.state.requests.filter((request) => request.startsWith("PATCH")).length;
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((row) => row.memberId === id && ["assigned", "replacement"].includes(row.status)) && id !== leaving.memberId)!;
  const target = live(h, today).find((row) => row.status === "assigned")!;
  assert.equal((await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: free })).status, 200);
  await h.drain();
  assert.equal(h.discord.state.sent.length, 3);
  assert.deepEqual(h.discord.state.sent[2]!.body.allowed_mentions.users, [discordOf(free)]);
  assert.equal(h.discord.state.requests.filter((request) => request.startsWith("PATCH")).length, patches);
}));

test("Done on a shared row: one tick credits everyone on it, both can check out at the kiosk, and nobody on it can be moved", () => day(async (h, notion, today) => {
  const { kioskCheckOut } = await import("../src/kiosk.ts");
  matchAll(); everyoneHere(today);
  await h.drain();
  const pair = live(h, today).filter((row) => row.choreName === "Classroom");
  assert.equal(pair.length, 2);
  const row = logOf(h, today).find((item) => item.choreName === "Classroom")!;
  const page = notion.pages.get(row.pageId!);
  const reader = { page: (binding: string, id: string) => h.services().notion.page(binding, id) };
  const now = Date.now();
  doneFresh(h, now);
  h.test.run("UPDATE chores_settings SET gate_mode='block'");
  for (const holder of pair) assert.equal((await kioskCheckOut(kioskContext(h, today, holder.memberId!, { notion: reader }), now)).outcome, "block");

  // Ticked in Notion: the Done copy credits both holders.
  page.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  page.last_edited_time = new Date(Date.now() + 1000).toISOString();
  await later(h, 11);
  assert.deepEqual(live(h, today).filter((item) => item.choreName === "Classroom").map((item) => item.done), [1, 1]);
  assert.equal(logOf(h, today).find((item) => item.choreName === "Classroom")!.done, 1);
  for (const holder of pair) assert.deepEqual(await kioskCheckOut(kioskContext(h, today, holder.memberId!, { notion: reader }), now), { outcome: "allow" });
  // Ticked a moment ago, before the copy: the kiosk's live read of the row lets the first out and copies Done to both.
  h.test.run("UPDATE chores_assignments SET done=0"); h.test.run("UPDATE chores_log_rows SET done=0");
  doneFresh(h, now);
  assert.equal((await kioskCheckOut(kioskContext(h, today, pair[0]!.memberId!, { notion: reader }), now)).notice?.title, "Chore done, thanks!");
  assert.deepEqual(live(h, today).filter((item) => item.choreName === "Classroom").map((item) => item.done), [1, 1]);
  assert.deepEqual(await kioskCheckOut(kioskContext(h, today, pair[1]!.memberId!), now), { outcome: "allow" }, "the other holder out without asking Notion again");

  // Ticked: nobody on it can be reassigned by hand, replaced or reshuffled.
  const view = (await h.admin("GET", "/today")).body;
  assert.ok(view.assignments.filter((item: any) => item.choreName === "Classroom").every((item: any) => item.canReassign === false));
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((item) => item.memberId === id))!;
  const refused = await h.admin("POST", "/today/reassign-slot", { assignmentId: pair[0]!.id, expectedMemberId: pair[0]!.memberId, memberId: free });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /ticked Done/);
  attendance.present[today] = attendance.present[today]!.filter((item) => !pair.some((holder) => holder.memberId === item.memberId));
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  assert.deepEqual(live(h, today).filter((item) => item.choreName === "Classroom").map((item) => item.status), ["assigned", "assigned"], "gone home, but Done: both stay");
  everyoneHere(today); doneFresh(h);
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today })).status, 200);
  assert.ok(pair.every((holder) => live(h, today).find((item) => item.id === holder.id)!.status === "assigned"));
  await h.drain();
  assert.deepEqual(personOf(notion.pages.get(row.pageId!)), pair.map((holder) => accountOf(holder.memberId)).sort());
}));

test("a member not matched to a Notion account is left out of Person; a chore nobody could be picked for gets no row", () => day(async (h, notion, today) => {
  matchAll(); discordAll();
  await planOnly(h);
  const pair = live(h, today).filter((row) => row.choreName === "Classroom");
  matchAll(pair[0]!.memberId!);
  await h.drain();
  const page = notion.pages.get(logOf(h, today).find((row) => row.choreName === "Classroom")!.pageId);
  assert.deepEqual(personOf(page), [accountOf(pair[1]!.memberId)]);
  assert.ok(h.discord.state.sent[0]!.body.content.includes(`<@${discordOf(pair[0]!.memberId)}>`), "still named in Discord");
  const view = (await h.admin("GET", "/today")).body;
  assert.equal(view.assignments.find((row: any) => row.id === pair[0]!.id).noNotionAccount, true);
  assert.deepEqual(view.unmatched.map((row: any) => row.memberId), [pair[0]!.memberId]);
}));

test("a chore nobody could be picked for gets no row; one with a place left over lists only those picked", () => day(async (h, notion, today) => {
  matchAll();
  attendance.expected[today] = members.slice(0, 2).map((member) => ({ memberId: member.id, expected: true, reason: "expected" }));
  await h.drain();
  const rows = live(h, today);
  const held = [...new Set(rows.filter((row) => row.memberId).map((row) => row.choreName))].sort();
  assert.equal(rows.filter((row) => row.memberId).length, 2);
  assert.deepEqual(logRows(notion).map(titleOf).sort(), held, "a row only for chores someone holds");
  for (const page of logRows(notion)) assert.deepEqual(personOf(page), rows.filter((row) => row.choreName === titleOf(page) && row.memberId).map((row) => accountOf(row.memberId)).sort());
  assert.ok(h.test.rows("SELECT 1 FROM chores_log_rows WHERE notion_state<>'created'").length === 0);
}));

test("a Chore log row Notion already has is adopted by its Chore and Date, not made twice; Person writes are serialized", () => day(async (h, notion, today) => {
  matchAll();
  await h.drain();
  const before = logRows(notion).length;
  const row = logOf(h, today)[0]!;
  // The create's answer was lost, and someone renamed the row in Notion meanwhile: found by Chore and Date, not by title.
  h.test.run("UPDATE chores_log_rows SET notion_state='uncertain',notion_page_id=NULL,notion_url=NULL,people_synced_rev=0,updated_ms=0 WHERE chore_page_id=?", row.choreId);
  notion.pages.get(row.pageId!).properties.Name.title = [{ plain_text: "Renamed", text: { content: "Renamed" } }];
  await h.drain();
  assert.equal(logRows(notion).length, before, "no second row");
  const adopted = logOf(h, today).find((item) => item.choreId === row.choreId)!;
  assert.deepEqual([adopted.state, adopted.pageId, adopted.url], ["created", row.pageId, row.url]);
  assert.equal(adopted.synced, adopted.rev, "Person written again from the holders now");
  // No member names in the Chore log title: Person says who.
  assert.ok(logRows(notion).every((page: any) => !/Test Student/.test(titleOf(page))));

  // Person writes: one run at a time holds a row; the next write carries the holders as they are then.
  const patches = () => notion.calls.filter((call) => call.method === "PATCH" && call.path === `/pages/${row.pageId}`).length;
  const written = patches();
  h.test.run("UPDATE chores_log_rows SET people_rev=people_rev+2,people_lease_ms=? WHERE chore_page_id=?", Date.now() + 60_000, row.choreId);
  await h.drain();
  assert.equal(patches(), written, "held by another run: not written");
  h.test.run("UPDATE chores_log_rows SET people_lease_ms=0 WHERE chore_page_id=?", row.choreId);
  await h.drain();
  assert.equal(patches(), written + 1, "one write covers both changes");
  const synced = logOf(h, today).find((item) => item.choreId === row.choreId)!;
  assert.equal(synced.synced, synced.rev);
  assert.deepEqual(personOf(notion.pages.get(row.pageId!)), live(h, today).filter((item) => item.choreId === row.choreId).map((item) => accountOf(item.memberId)).sort());
}));

test("checklist: a new row starts with a copy of the chore page's body, to-dos unticked and other blocks left out", () => day(async (h, notion, today) => {
  matchAll();
  const classroom = chores[0]!.id;
  notion.blocks.set(classroom, [
    { object: "block", id: "b0000000-0000-4000-8000-000000000001", type: "heading_2", created_time: "2026-11-01T00:00:00.000Z", has_children: false, heading_2: { rich_text: [{ ...text("Before you start"), annotations: { ...text("").annotations, bold: true } }], is_toggleable: false, color: "default" } },
    { object: "block", id: "b0000000-0000-4000-8000-000000000002", type: "to_do", has_children: false, to_do: { rich_text: [text("Wipe the tables")], checked: true, color: "default" } },
    { object: "block", id: "b0000000-0000-4000-8000-000000000003", type: "image", has_children: false, image: { type: "external", external: { url: "https://example.test/tables.png" } } },
    { object: "block", id: "b0000000-0000-4000-8000-000000000004", type: "bulleted_list_item", has_children: true, bulleted_list_item: { rich_text: [text("Chairs up", "https://example.test/how")], color: "default" } },
    { object: "block", id: "b0000000-0000-4000-8000-000000000005", type: "toggle", has_children: true, toggle: { rich_text: [text("More")], color: "default" } },
    { object: "block", id: "b0000000-0000-4000-8000-000000000006", type: "paragraph", has_children: false, paragraph: { rich_text: [{ type: "mention", mention: { type: "user", user: { object: "user", id: personA } }, plain_text: "@Test Coach", href: null, annotations: text("").annotations }] } },
  ]);
  // Read while Chores is off, one chore's body per unit, through Core's pages.content.
  h.settings({ enabled: false });
  await h.drain();
  assert.ok(notion.calls.some((call) => call.method === "GET" && call.path.startsWith(`/blocks/${classroom}/children`)));
  h.settings({ enabled: true });
  await h.drain();
  const row = logOf(h, today).find((item) => item.choreName === "Classroom")!;
  assert.deepEqual(notion.blocks.get(row.pageId!), [
    { object: "block", type: "heading_2", heading_2: { rich_text: [{ ...plain("Before you start"), annotations: { ...plain("").annotations, bold: true } }], color: "default" } },
    { object: "block", type: "to_do", to_do: { rich_text: [plain("Wipe the tables")], color: "default", checked: false } },
    { object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: [plain("Chairs up", "https://example.test/how")], color: "default" } },
    { object: "block", type: "paragraph", paragraph: { rich_text: [plain("@Test Coach")] } },
  ]);
  const create = notion.calls.find((call) => call.method === "POST" && call.path === "/pages" && call.body.children)!;
  assert.doesNotMatch(JSON.stringify(create.body.children), /"(id|created_time|has_children|plain_text|href|mention|is_toggleable)"/, "nothing read-only is sent back");
  // A chore page with no body: its row has none.
  assert.equal(notion.blocks.get(logOf(h, today).find((item) => item.choreName === "Sweep pit")!.pageId!), undefined);
  // Rows already made keep their copy when the chore page changes; the next sweep reads it again for new rows.
  notion.blocks.set(classroom, [{ object: "block", type: "paragraph", paragraph: { rich_text: [text("New list")] } }]);
  notion.rows.get(ids.choresSource)!.find((item: any) => item.id === classroom).last_edited_time = "2026-12-01T00:00:00.000Z";
  assert.equal((await h.admin("POST", "/catalog/refresh", {})).status, 200);
  await h.drain();
  assert.equal(JSON.parse(h.test.rows<{ body: string }>("SELECT body_json AS body FROM chores_catalog WHERE page_id=?", classroom)[0]!.body)[0].paragraph.rich_text[0].text.content, "New list");
  assert.equal(notion.blocks.get(row.pageId!)!.length, 4);
}));

test("an older Core without page bodies: no checklist is read, and rows are made without one", () => day(async (h, notion) => {
  h.core.state.legacy = true;
  notion.blocks.set(chores[0]!.id, [{ object: "block", type: "paragraph", paragraph: { rich_text: [text("Wipe the tables")] } }]);
  await h.drain();
  assert.equal(notion.calls.filter((call) => call.path.startsWith("/blocks/")).length, 0);
  assert.equal(logRows(notion).length, 3);
  assert.ok(notion.calls.filter((call) => call.method === "POST" && call.path === "/pages").every((call) => !call.body.children));
}));

test("upgrade day: today's rows planned before the update keep one row per person, Reassigned and Missed until they age out", () => day(async (h, notion, today) => {
  await oldLayout(h);
  await h.drain();
  let rows = live(h, today);
  assert.equal(rows.length, 4);
  assert.ok(rows.every((row) => row.status === "assigned" && row.notionState === "created" && row.notionPageId));
  assert.equal(logRows(notion).length, 4, "one row per person, as before");
  assert.ok(logRows(notion).every((page: any) => / #\d – \d{4}-\d\d-\d\d$/.test(titleOf(page))));
  assert.equal(h.test.rows("SELECT 1 FROM chores_log_rows").length, 0);
  assert.equal(h.discord.state.edits.length, 0, "the old post isn't edited");

  // A forgotten row is adopted by its title, not made twice.
  const forgotten = rows[0]!;
  h.test.run("UPDATE chores_assignments SET notion_state='uncertain',notion_page_id=NULL,updated_ms=0 WHERE id=?", forgotten.id);
  await h.drain();
  assert.equal(logRows(notion).length, 4);
  assert.equal(live(h, today)[0]!.notionPageId, forgotten.notionPageId);

  // A holder goes home: their row says Reassigned, the replacement gets a row of their own, and the reply names the change.
  const leaving = rows.find((row) => attendance.present[today]!.some((present) => present.memberId === row.memberId))!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  rows = live(h, today);
  assert.equal(notion.pages.get(rows.find((row) => row.id === leaving.id)!.notionPageId!).properties.Status.select.id, "stat-2");
  const replacement = rows.find((row) => row.status === "replacement");
  if (replacement) {
    assert.equal(notion.pages.get(replacement.notionPageId!).properties.Status.select.id, "stat-1");
    assert.match(h.discord.state.sent[1]!.body.content, /replaces/);
  }
  assert.equal(h.discord.state.sent[1]!.body.message_reference.message_id, h.discord.state.sent[0]!.id);
  assert.equal(h.discord.state.edits.length, 0);
  assert.equal(h.test.rows("SELECT 1 FROM chores_log_rows").length, 0);

  // After the day: an unticked old row says Missed, a ticked one stays as it is.
  const yesterday = addDays(today, -1);
  h.test.run("UPDATE chores_assignments SET run_date=?", yesterday);
  const kept = live(h, yesterday).filter((row) => row.status === "assigned");
  h.test.run("UPDATE chores_assignments SET done=1 WHERE id=?", kept[0]!.id);
  await h.drain();
  assert.equal(notion.pages.get(kept[0]!.notionPageId!).properties.Status.select.id, "stat-0");
  assert.equal(notion.pages.get(kept[1]!.notionPageId!).properties.Status.select.id, "stat-3");
  if (replacement) assert.equal(notion.pages.get(replacement.notionPageId!).properties.Status.select.id, "stat-3");
}));

test("upgrade day: once the Chore log is verified again without the Reassigned option, an old row is left as it is", () => day(async (h, notion, today) => {
  await oldLayout(h);
  await h.drain();
  assert.equal((await h.setup("POST", "/verify", {})).status, 200);
  const leaving = live(h, today).find((row) => attendance.present[today]!.some((present) => present.memberId === row.memberId))!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  const rows = live(h, today);
  assert.equal(rows.find((row) => row.id === leaving.id)!.notionState, "created");
  assert.equal(notion.pages.get(leaving.notionPageId!).properties.Status.select.id, "stat-0", "no Reassigned option to write");
  const replacement = rows.find((row) => row.status === "replacement");
  if (replacement) assert.equal(notion.pages.get(replacement.notionPageId!).properties.Status.select.id, "stat-0", "Assigned, with no Replacement option");
  assert.equal(h.test.rows<{ state: string }>("SELECT status FROM chores_runs WHERE pass='reassign'").length, 1);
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
  assert.ok(logOf(h, today).every((row) => row.state === "pending"), "no row was charged for the failed read");
  assert.equal(h.test.rows<{ attempts: number }>("SELECT MAX(attempts) AS attempts FROM chores_log_rows")[0]!.attempts, 0);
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
test("review fix (upgrade day): a late replacement reply still names who was replaced", () => day(async (h, _notion, today) => {
  await oldLayout(h);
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
}));
test("race: a replacement whose member was hand-assigned a chore meanwhile leaves the slot unfilled, not with the absent holder", () => day(async (h, _notion, today) => {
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
  h.test.run("UPDATE chores_log_rows SET notion_state='pending' WHERE chore_page_id=?", other.choreId);
  assert.deepEqual(await kioskCheckOut(context(other.memberId!), now), { outcome: "allow" }, "no Chore log row to tick");
  h.test.run("UPDATE chores_log_rows SET notion_state='created' WHERE chore_page_id=?", other.choreId);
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


test("Reshuffle chores: chores not Done move to checked-in members on the same Chore log rows; the post is edited and the new holders pinged", () => day(async (h, notion, today) => {
  matchAll(); discordAll();
  await h.drain();
  const before = live(h, today).filter((row) => row.status === "assigned");
  assert.equal(before.length, 4);
  const pagesBefore = logOf(h, today).map((row) => row.pageId);
  // Sweep pit is ticked Done: its holder keeps it.
  const doneRow = before.find((row) => row.choreName === "Sweep pit")!;
  h.test.run("UPDATE chores_assignments SET done=1 WHERE id=?", doneRow.id);
  h.test.run("UPDATE chores_log_rows SET done=1 WHERE chore_page_id=?", doneRow.choreId);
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
  const result = await h.admin("POST", "/today/reshuffle", { date: today }, "operator");
  assert.equal(result.status, 200, result.text);
  const { changed, unfilled, kept } = result.body.reshuffled;
  assert.equal(kept, 1);
  assert.ok(changed >= 2, `the two members without a chore take one each (changed ${changed})`);
  const beforeIds = new Set(before.map((row) => row.id));
  const fresh = () => live(h, today).filter((row) => !beforeIds.has(row.id));
  assert.equal(changed, fresh().length, "the count is what the batch made");
  assert.ok(fresh().every((row) => row.status === "assigned" && row.notionState === "skipped"), "new holders are plain Assigned rows, with no Chore log row of their own");
  assert.equal(unfilled, 0);
  const rows = live(h, today);
  assert.equal(rows.find((row) => row.id === doneRow.id)!.status, "assigned", "the Done chore keeps its holder");
  const holders = rows.filter((row) => row.status === "assigned" || row.status === "replacement");
  assert.equal(holders.length, 4);
  assert.equal(new Set(holders.map((row) => row.memberId)).size, 4, "nobody has two chores");
  assert.ok(free.every((id) => holders.some((row) => row.memberId === id)), "members without a chore went first");

  const sent = h.discord.state.sent.length;
  await h.drain();
  assert.deepEqual(logOf(h, today).map((row) => row.pageId), pagesBefore, "the same rows");
  assert.equal(logRows(notion).length, 3, "nothing trashed, nothing added");
  for (const row of logOf(h, today)) assert.deepEqual(personOf(notion.pages.get(row.pageId)), holders.filter((holder) => holder.choreId === row.choreId).map((holder) => accountOf(holder.memberId)).sort(), `${row.choreName}: Person is who holds it now`);
  assert.ok(logRows(notion).every((row: any) => row.properties.Status.select.id === "stat-0"));
  // The post edited; one reply pinging exactly the members newly given a chore.
  assert.ok(holders.every((holder) => h.discord.state.edits.at(-1)!.body.content.includes(`<@${discordOf(holder.memberId)}>`)));
  assert.equal(h.discord.state.sent.length, sent + 1);
  const reply = h.discord.state.sent.at(-1)!.body;
  assert.equal(reply.message_reference.message_id, h.discord.state.sent[0]!.id);
  assert.deepEqual([...reply.allowed_mentions.users].sort(), fresh().map((row) => discordOf(row.memberId)).sort());
  assert.equal(reply.content.split(" ").length, fresh().length, "mentions only");
  // Reshuffled-away holdings don't count as chore days.
  const { daysAssigned } = await import("../src/run.ts");
  const counted = await daysAssigned(h.db as any, { date: addDays(today, 1), seasonStart: null });
  assert.equal([...counted.values()].reduce((sum, value) => sum + value, 0), 4);

  h.test.run("UPDATE chores_assignments SET done=1 WHERE status IN ('assigned','replacement')");
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today }, "operator")).body.code, "nothing_to_reshuffle");
}));

test("review fixes: a reshuffle before the post goes out is in the post, so nobody is pinged twice; a Done row with no member stays; a stuck update expires", () => day(async (h, _notion, today) => {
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
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_pending'").length, 1, "the update is queued behind the post");
  h.discord.state.ready = true;
  await h.drain();
  assert.equal(h.discord.state.sent.length, 1, "the post shows the reshuffled chores; nobody is left to ping");
  const holders = live(h, today).filter((row) => row.status === "assigned" && row.memberId);
  for (const holder of holders) if (discordOf(holder.memberId)) assert.ok(h.discord.state.sent[0]!.body.content.includes(`<@${discordOf(holder.memberId)}>`));
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_skipped'").length, 1);

  // An update claimed and never finished stops blocking after 10 minutes, and is never resent.
  h.test.run("INSERT INTO chores_events(installation_id,id,kind,run_date,detail_json,created_ms) VALUES ('primary',?,'list.discord_sending',?,?,?)", crypto.randomUUID(), today, JSON.stringify({ date: today, sentMs: Date.now() - 11 * 60_000 }), Date.now());
  assert.equal((await h.admin("GET", "/today")).body.listPost.state, "pending");
  await step(h.db as any, h.services() as any, Date.now());
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_sending'").length, 0);
  assert.equal((await h.admin("GET", "/today")).body.listPost.state, "uncertain");
  assert.equal(h.discord.state.sent.length, 1);
}));

test("Reshuffle starts fresh: an earlier replacement's Reassigned and Replacement rows go, everyone is Assigned, on the same Chore log rows", () => day(async (h, notion, today) => {
  matchAll();
  await h.drain();
  const pages = logOf(h, today).map((row) => row.pageId);
  // A holder leaves and the replacement pass replaces them: a Reassigned row and a Replacement row in LancerLogin.
  const leaving = live(h, today).find((row) => row.status === "assigned" && attendance.present[today]!.some((present) => present.memberId === row.memberId))!;
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== leaving.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).status, 200);
  await h.drain();
  assert.ok(h.test.rows("SELECT 1 FROM chores_assignments WHERE status='reassigned'").length >= 1, "the replacement pass left Reassigned rows");
  attendance.present[today]!.push({ memberId: "m-f", meetingId: "meeting-1", firstCheckInAt: `${today}T20:00:00.000Z`, checkedOut: false });

  const result = await h.admin("POST", "/today/reshuffle", { date: today }, "operator");
  assert.equal(result.status, 200, result.text);
  assert.ok(result.body.assignments.every((row: { status: string }) => row.status === "assigned" || row.status === "unfilled"), "Today's chores shows no Reassigned or Replacement rows");
  assert.ok(result.body.assignments.every((row: { replaces: string | null }) => row.replaces === null));
  await h.drain();
  assert.equal(h.test.rows("SELECT 1 FROM chores_assignments WHERE status IN ('reassigned','replacement')").length, 0, "nothing of the old assignments is left");
  assert.ok(logRows(notion).every((row: any) => row.properties.Status.select.id === "stat-0"), "the Chore log shows only Assigned rows");
  assert.deepEqual(logOf(h, today).filter((row) => pages.includes(row.pageId)).length, pages.length, "the same rows, none trashed");
  assert.ok(!notion.calls.some((call) => call.method === "PATCH" && call.body?.in_trash));
}));

test("kiosk: before reminding or refusing, check-out reads the Chore log row; Done there lets the member out at once", () => day(async (h, notion, today) => {
  const { kioskCheckOut, liveDoneMs } = await import("../src/kiosk.ts");
  await h.drain();
  const holder = live(h, today).find((row) => row.status === "assigned" && row.memberId)!;
  const pageId = logOf(h, today).find((row) => row.choreId === holder.choreId)!.pageId!;
  let reads = 0;
  const reader = { page: async (binding: string, id: string) => { reads++; return h.services().notion.page(binding, id); } };
  const context = (extra: object = { notion: reader }) => kioskContext(h, today, holder.memberId!, extra);
  const now = Date.now();
  doneFresh(h, now);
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

test("Missed per row: after its day an unticked Chore log row says Missed, a ticked one stays Assigned, and a late tick puts it back", () => day(async (h, notion, today) => {
  await h.drain();
  const yesterday = addDays(today, -1);
  const status = (pageId: string | null) => notion.pages.get(pageId!)?.properties.Status.select.id;

  // Today's chores are never marked, Done or not.
  assert.equal(await h.drain(), 0);
  assert.ok(logOf(h, today).every((row) => status(row.pageId) === "stat-0" && row.missed === null));

  // The day ends: the ticked chore stays Assigned, the others say Missed; one deleted in Notion fails alone, and a chore
  // older than 30 days is left as it is.
  h.test.run("UPDATE chores_assignments SET run_date=?", yesterday);
  h.test.run("UPDATE chores_log_rows SET run_date=?", yesterday);
  const [ticked, missed, deleted] = logOf(h, yesterday);
  h.test.run("UPDATE chores_log_rows SET done=1 WHERE chore_page_id=?", ticked!.choreId);
  notion.pages.delete(deleted!.pageId!);
  await h.drain();
  assert.equal(logOf(h, yesterday).find((row) => row.choreId === deleted!.choreId)!.missed, null);
  await h.drain(); await h.drain(); await h.drain();
  const after = (row: { choreId: string }) => logOf(h, yesterday).find((item) => item.choreId === row.choreId)!;
  assert.equal(status(ticked!.pageId), "stat-0");
  assert.equal(after(ticked!).missed, null);
  assert.equal(status(missed!.pageId), "stat-3", "Missed");
  assert.equal(after(missed!).missed, "marked");
  assert.equal(after(deleted!).missed, "failed");
  assert.equal(h.test.rows<{ code: string | null }>("SELECT rejection_code AS code FROM chores_notion")[0]!.code, null, "one deleted row doesn't stop Chores");
  assert.equal(await h.drain(), 0, "nothing is written twice");
  h.test.run("UPDATE chores_log_rows SET run_date='2000-01-01',missed=NULL WHERE chore_page_id=?", ticked!.choreId);
  h.test.run("UPDATE chores_log_rows SET done=0 WHERE chore_page_id=?", ticked!.choreId);
  assert.equal(await h.drain(), 0, "older than 30 days: left as it is");

  // Ticked late: Done is copied to everyone on the row, credit counts, and Status goes back to Assigned.
  const page = notion.pages.get(missed!.pageId!);
  page.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  page.last_edited_time = new Date(Date.now() + 1000).toISOString();
  await later(h, 11);
  assert.equal(after(missed!).done, 1);
  assert.ok(live(h, yesterday).filter((row) => row.choreId === missed!.choreId && row.status === "assigned").every((row) => row.done === 1));
  assert.equal(status(missed!.pageId), "stat-0");
  assert.equal(after(missed!).missed, null);
}));

test("Missed: verified before 1.6.0, nothing is marked until the Status column has a Missed option, and Admins are told", () => day(async (h, notion, today) => {
  await h.drain();
  const schema = JSON.parse(h.test.rows<{ json: string }>("SELECT schema_json AS json FROM chores_notion")[0]!.json);
  schema.log.properties.status.options = schema.log.properties.status.options.filter((option: { name: string }) => option.name !== "Missed");
  h.test.run("UPDATE chores_notion SET schema_json=?", JSON.stringify(schema));
  h.test.run("UPDATE chores_assignments SET run_date=date(?, '-1 day')", today);
  h.test.run("UPDATE chores_log_rows SET run_date=date(?, '-1 day')", today);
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

test("review fix: a ticked chore can't be changed through an unfilled place, and nobody is added to a ticked row", () => day(async (h, notion, today) => {
  matchAll(); everyoneHere(today);
  await h.drain();
  const classroom = live(h, today).filter((row) => row.choreName === "Classroom");
  // One Classroom place is left unfilled, then the row is ticked Done: the unfilled place has no Done copy of its own.
  h.test.run("UPDATE chores_assignments SET status='unfilled',member_id=NULL,member_name=NULL WHERE id=?", classroom[1]!.id);
  const row = logOf(h, today).find((item) => item.choreName === "Classroom")!;
  const page = notion.pages.get(row.pageId!);
  page.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  page.last_edited_time = new Date(Date.now() + 1000).toISOString();
  await later(h, 11);
  assert.equal(logOf(h, today).find((item) => item.choreName === "Classroom")!.done, 1);
  assert.equal(live(h, today).find((item) => item.id === classroom[1]!.id)!.done, 0);
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((item) => item.memberId === id && ["assigned", "replacement"].includes(item.status)))!;
  const fill = await h.admin("POST", "/today/reassign-slot", { assignmentId: classroom[1]!.id, expectedMemberId: null, memberId: free });
  assert.equal(fill.status, 409);
  assert.match(fill.body.error, /ticked Done/);
  assert.equal((await h.admin("GET", "/today")).body.assignments.find((item: any) => item.id === classroom[1]!.id).canReassign, false);
  const patches = () => notion.calls.filter((call) => call.method === "PATCH" && call.path === `/pages/${row.pageId}`).length;
  const before = patches();
  doneFresh(h);
  assert.equal((await h.admin("POST", "/today/reshuffle", { date: today })).status, 200);
  assert.equal(live(h, today).find((item) => item.id === classroom[1]!.id)!.status, "unfilled", "the reshuffle leaves the ticked chore's place alone");
  await h.drain();
  assert.equal(patches(), before, "Person isn't written on the ticked row");
}));

test("review fix: holder changes wait for a fresh Done copy, and Person is never written on a row ticked in Notion meanwhile", () => day(async (h, notion, today) => {
  matchAll(); everyoneHere(today);
  await h.drain();
  h.test.run("UPDATE chores_sync SET finished_ms=0 WHERE stream='done'");
  const target = live(h, today).find((row) => row.status === "assigned")!;
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((row) => row.memberId === id))!;
  const refused = await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: free });
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /15 minutes/);
  attendance.present[today] = attendance.present[today]!.filter((row) => row.memberId !== target.memberId);
  assert.equal((await h.admin("POST", "/today/reassign", { date: today })).body.code, "done_stale");
  assert.equal(h.test.rows("SELECT 1 FROM chores_runs WHERE pass='reassign'").length, 0);

  // A change waiting to be written to a row ticked in Notion since the last Done copy: read first, never written.
  const row = logOf(h, today).find((item) => item.choreId === target.choreId)!;
  notion.pages.get(row.pageId!).properties.Done = { id: "done", type: "checkbox", checkbox: true };
  h.test.run("UPDATE chores_log_rows SET people_rev=people_rev+1 WHERE chore_page_id=?", row.choreId);
  const patches = () => notion.calls.filter((call) => call.method === "PATCH" && call.path === `/pages/${row.pageId}`).length;
  const before = patches();
  await h.drain();
  assert.equal(patches(), before);
  const after = logOf(h, today).find((item) => item.choreId === row.choreId)!;
  assert.deepEqual([after.done, after.synced === after.rev], [1, true]);
  assert.ok(live(h, today).filter((item) => item.choreId === row.choreId && item.status === "assigned").every((item) => item.done === 1));
}));

test("review fix: a shared row whose creates used up their tries fails, so the run finishes and the links are edited in", () => day(async (h, _notion, today) => {
  matchAll();
  await planOnly(h);
  h.test.run("UPDATE chores_log_rows SET attempts=5 WHERE chore_name='Classroom'");
  await h.drain();
  assert.deepEqual(logOf(h, today).map((row) => [row.choreName, row.state]), [["Classroom", "failed"], ["Sweep pit", "created"], ["Whiteboards", "created"]]);
  assert.equal(h.test.rows<{ status: string }>("SELECT status FROM chores_runs WHERE pass='assign'")[0]!.status, "done");
  assert.equal(h.discord.state.edits.length, 1);
  assert.match(h.discord.state.edits[0]!.body.content, /\[Sweep pit\]\(</);
}));

test("review fix: a checklist is capped well under Notion's request size, and a create refused with its body is made without it", () => day(async (h, notion, today) => {
  const { copyBlocks, maxBodyBytes } = await import("../src/notion.ts");
  const long = Array.from({ length: 100 }, (_, index) => ({ type: "paragraph", paragraph: { rich_text: [text(`${index} `.padEnd(1900, "x"))] } }));
  const copied = copyBlocks(long);
  assert.ok(copied.length < 100 && copied.length > 10);
  assert.ok(new TextEncoder().encode(JSON.stringify(copied)).byteLength <= maxBodyBytes);
  assert.equal(copied[0]!.paragraph.rich_text[0].text.content.startsWith("0 "), true, "the blocks that don't fit are the last ones");

  matchAll();
  notion.blocks.set(chores[0]!.id, [{ object: "block", type: "paragraph", paragraph: { rich_text: [text("Wipe the tables")] } }]);
  h.settings({ enabled: false });
  await h.drain();
  h.settings({ enabled: true });
  notion.refuseChildren = true;
  await h.drain();
  const row = logOf(h, today).find((item) => item.choreName === "Classroom")!;
  assert.equal(row.state, "created");
  assert.equal(notion.blocks.get(row.pageId!), undefined, "made without the checklist");
  assert.equal(notion.calls.filter((call) => call.method === "POST" && call.path === "/pages" && call.body.children).length, 1, "the body was tried once");
}));

test("review fix: an older edit can't overwrite a newer one's record; the post is edited again", () => day(async (h, _notion, today) => {
  matchAll();
  let raced = false;
  // Another run edits the post while this one's edit is in flight.
  h.discord.state.fail = (method) => { if (method === "PATCH" && !raced) { raced = true; h.test.run("UPDATE chores_runs SET post_body='newer' WHERE pass='assign'"); } return undefined; };
  await h.drain();
  assert.equal(h.discord.state.edits.length, 2, "edited again with the chores as they stand");
  assert.match(h.test.rows<{ body: string }>("SELECT post_body AS body FROM chores_runs WHERE pass='assign'")[0]!.body, /^\*\*Chores – /);
}));

test("review fix: an update made while the post is unclear waits for it instead of being dropped", () => day(async (h, _notion, today) => {
  matchAll(); discordAll(); everyoneHere(today);
  const { DiscordError } = await import("./helpers/harness.ts");
  h.discord.state.fail = (method) => method === "POST" ? new DiscordError(undefined) : undefined;
  await h.drain();
  h.discord.state.fail = undefined;
  assert.equal(h.test.rows<{ state: string }>("SELECT discord_state AS state FROM chores_runs WHERE pass='assign'")[0]!.state, "uncertain");
  const target = live(h, today).find((row) => row.status === "assigned")!;
  const free = members.map((member) => member.id).find((id) => !live(h, today).some((row) => row.memberId === id))!;
  assert.equal((await h.admin("POST", "/today/reassign-slot", { assignmentId: target.id, expectedMemberId: target.memberId, memberId: free })).status, 200);
  await h.drain();
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_pending'").length, 1, "still queued");
  assert.equal(h.discord.state.sent.length, 0);
  assert.equal((await h.admin("POST", "/today/retry-discord", { date: today, pass: "assign" })).status, 200);
  await later(h, 6);
  assert.equal(h.discord.state.sent.length, 1, "the post, with the new holder on it; nobody pinged twice");
  assert.ok(h.discord.state.sent[0]!.body.allowed_mentions.users.includes(discordOf(free)));
  assert.equal(h.test.rows("SELECT 1 FROM chores_events WHERE kind='list.discord_skipped'").length, 1);
}));

test("review fix: the links edit waits out a rate limit, and retries a failed edit a few times", () => day(async (h, _notion) => {
  matchAll();
  const { DiscordError } = await import("./helpers/harness.ts");
  let fails: (InstanceType<typeof DiscordError>)[] = [new DiscordError(429, 120_000)];
  h.discord.state.fail = (method) => method === "PATCH" ? fails.shift() : undefined;
  const run = () => h.test.rows<{ dirty: number; retry: number; tries: number }>("SELECT post_dirty AS dirty,post_retry_ms AS retry,post_edit_tries AS tries FROM chores_runs WHERE pass='assign'")[0]!;
  const start = Date.now();
  await h.drain();
  assert.equal(h.discord.state.edits.length, 0);
  assert.equal(run().dirty, 1);
  assert.ok(run().retry >= start + 120_000, "waits for Retry-After");
  await later(h, 1);
  assert.equal(h.discord.state.edits.length, 0, "not before Retry-After");
  fails = [new DiscordError(500)];
  await later(h, 3);
  assert.deepEqual([run().dirty, run().tries], [1, 1], "a 5xx keeps it dirty");
  await later(h, 5);
  assert.equal(h.discord.state.edits.length, 1);
  assert.deepEqual([run().dirty, run().tries], [0, 0]);
  // Failing every time: given up after three tries.
  h.test.run("UPDATE chores_runs SET post_dirty=1,post_body=NULL WHERE pass='assign'");
  fails = [new DiscordError(500), new DiscordError(500), new DiscordError(500), new DiscordError(500)];
  await later(h, 7); await later(h, 9); await later(h, 11); await later(h, 13);
  assert.deepEqual([run().dirty, run().tries, fails.length], [0, 3, 1]);
}));

test("N37: a change after the links edit was given up gets the full tries again", () => day(async (h) => {
  matchAll();
  const { DiscordError } = await import("./helpers/harness.ts");
  let fails: (InstanceType<typeof DiscordError>)[] = [new DiscordError(500), new DiscordError(500), new DiscordError(500)];
  h.discord.state.fail = (method) => method === "PATCH" ? fails.shift() : undefined;
  const run = () => h.test.rows<{ dirty: number; tries: number }>("SELECT post_dirty AS dirty,post_edit_tries AS tries FROM chores_runs WHERE pass='assign'")[0]!;
  await h.drain(); await later(h, 2); await later(h, 4);
  assert.deepEqual([run().dirty, run().tries, h.discord.state.edits.length], [0, 3, 0], "given up after three tries");
  // A Chore log row is written again later: its link belongs in the post, which gets three more tries.
  h.test.run("UPDATE chores_log_rows SET notion_state='pending',notion_page_id=NULL,notion_url=NULL,attempts=0 WHERE chore_name='Sweep pit'");
  fails = [new DiscordError(500)];
  await later(h, 6);
  assert.deepEqual([run().dirty, run().tries], [1, 1], "still dirty after one failed try");
  await later(h, 8);
  assert.equal(h.discord.state.edits.length, 1);
  assert.deepEqual([run().dirty, run().tries], [0, 0]);
}));

test("N38: after the Chores database is changed, no assignment pass uses the previous database's chores", () => day(async (h, notion, today) => {
  h.settings({ enabled: false });
  await h.drain();
  assert.equal(h.test.rows("SELECT 1 FROM chores_catalog WHERE active=1").length, 3, "the first database's chores");
  // Another Chores database with a chore of its own, and the Chore log's Chore relation pointing at it.
  notion.sources.set(ids.otherSource, { ...choresSource(), id: ids.otherSource, title: [{ plain_text: "Test Chores 2" }] });
  notion.rows.set(ids.otherSource, [{ ...choreRow({ id: "e0000000-0000-4000-8000-000000000001", name: "Test other chore" }), parent: { type: "data_source_id", data_source_id: ids.otherSource } }]);
  notion.sources.get(ids.logSource).properties.Chore.relation.data_source_id = ids.otherSource;
  h.core.bind("chores", { databaseId: ids.choresDatabase, dataSourceId: ids.otherSource, name: "Test Chores 2" });
  const verified = await h.setup("POST", "/verify", {});
  assert.equal(verified.status, 200, verified.text);
  h.settings({ enabled: true });
  await h.drain();
  assert.deepEqual([...new Set(live(h, today).map((row) => row.choreName))], ["Test other chore"]);
  // Verifying the same database again keeps its copy.
  assert.equal((await h.setup("POST", "/verify", {})).status, 200);
  assert.equal(h.test.rows("SELECT 1 FROM chores_catalog WHERE active=1").length, 1);
}));

test("N38: a catalogue sweep part way through when another Chores database is chosen never leaves a partial or mixed list", () => day(async (h, notion, today) => {
  const newChores = ["e0000000-0000-4000-8000-000000000001", "e0000000-0000-4000-8000-000000000002", "e0000000-0000-4000-8000-000000000003"];
  /** Another Chores database with three chores of its own, bound in Core and verified in Chores. */
  const switchDatabase = async () => {
    notion.sources.set(ids.otherSource, { ...choresSource(), id: ids.otherSource, title: [{ plain_text: "Test Chores 2" }] });
    notion.rows.set(ids.otherSource, newChores.map((id, index) => ({ ...choreRow({ id, name: `Test other chore ${index + 1}` }), parent: { type: "data_source_id", data_source_id: ids.otherSource } })));
    notion.sources.get(ids.logSource).properties.Chore.relation.data_source_id = ids.otherSource;
    h.core.bind("chores", { databaseId: ids.choresDatabase, dataSourceId: ids.otherSource, name: "Test Chores 2" });
    const verified = await h.setup("POST", "/verify", {});
    assert.equal(verified.status, 200, verified.text);
  };
  const chosen = () => [...new Set(live(h, today).map((row) => row.choreName))].sort();
  const active = () => h.test.rows<{ id: string }>("SELECT page_id AS id FROM chores_catalog WHERE active=1").map((row) => row.id).sort();
  notion.pageSize = 1;
  h.settings({ enabled: false });
  await h.job();
  assert.equal(h.test.rows<{ phase: string }>("SELECT phase FROM chores_sync WHERE stream='catalog'")[0]!.phase, "read", "page 1 of the first database read; the sweep goes on");

  // The database is changed between two pages. The next pass reads the whole new database before it picks.
  await switchDatabase();
  h.settings({ enabled: true });
  await h.drain();
  assert.deepEqual(chosen(), ["Test other chore 1", "Test other chore 2", "Test other chore 3"]);
  assert.deepEqual(active(), newChores);
}));

test("N38: a sweep page read from the previous Chores database while another is verified is not written", () => day(async (h, notion, today) => {
  const newChores = ["e0000000-0000-4000-8000-000000000001", "e0000000-0000-4000-8000-000000000002"];
  notion.pageSize = 1;
  h.settings({ enabled: false });
  await h.job();
  // Page 2 of the first database is in flight when an Admin verifies another Chores database.
  let switched = false;
  notion.on(new RegExp(`^POST /data_sources/${ids.choresSource}/query$`), async (call) => {
    if (!switched) {
      switched = true;
      notion.sources.set(ids.otherSource, { ...choresSource(), id: ids.otherSource, title: [{ plain_text: "Test Chores 2" }] });
      notion.rows.set(ids.otherSource, newChores.map((id, index) => ({ ...choreRow({ id, name: `Test other chore ${index + 1}` }), parent: { type: "data_source_id", data_source_id: ids.otherSource } })));
      notion.sources.get(ids.logSource).properties.Chore.relation.data_source_id = ids.otherSource;
      h.core.bind("chores", { databaseId: ids.choresDatabase, dataSourceId: ids.otherSource, name: "Test Chores 2" });
      assert.equal((await h.setup("POST", "/verify", {})).status, 200);
    }
    const start = Number(call.body.start_cursor ?? 0);
    const rows = notion.rows.get(ids.choresSource)!;
    return notionResponse({ object: "list", results: rows.slice(start, start + 1), has_more: start + 1 < rows.length, next_cursor: start + 1 < rows.length ? String(start + 1) : null });
  });
  await h.job();
  assert.ok(switched);
  assert.equal(h.test.rows("SELECT 1 FROM chores_catalog").length, 0, "the old database's page isn't written after the change");
  h.settings({ enabled: true });
  await h.drain();
  assert.deepEqual([...new Set(live(h, today).map((row) => row.choreName))].sort(), ["Test other chore 1", "Test other chore 2"]);
  assert.deepEqual(h.test.rows<{ id: string }>("SELECT page_id AS id FROM chores_catalog WHERE active=1").map((row) => row.id).sort(), newChores);
}));

test("a quiet Chore log costs few queries: idle steps are skipped, unchanged rows aren't written, and settled edits stop coming back", () => day(async (h, notion, today) => {
  await h.drain();
  const doneRow = () => h.test.rows<{ watermark: string; due: number }>("SELECT watermark,next_due_ms AS due FROM chores_sync WHERE stream='done'")[0]!;
  const slice = async (minutes: number) => { const before = h.state.queries; const unit = await step(h.db, h.services() as any, Date.now() + minutes * 60_000); return { unit, queries: h.state.queries - before }; };
  // Nothing due: settings and connection in one batch, the day's passes, then one question for all steps.
  const idle = await slice(0);
  assert.equal(idle.unit, "idle"); assert.ok(idle.queries <= 4, `${idle.queries} queries`);

  // A sweep that finds the rows with Done as Chores has it writes none of them.
  h.test.run("UPDATE chores_log_rows SET done_synced_ms=1"); h.test.run("UPDATE chores_assignments SET done_synced_ms=1");
  await later(h, 6);
  const synced = () => h.test.rows("SELECT 1 FROM chores_log_rows WHERE done_synced_ms<>1").length + h.test.rows("SELECT 1 FROM chores_assignments WHERE done_synced_ms<>1").length;
  assert.equal(synced(), 0);

  // While the newest edit is recent, the next sweep still starts before it; once settled, after it.
  const newest = Math.max(...logRows(notion).map((row: any) => Date.parse(row.last_edited_time)));
  assert.ok(Date.parse(doneRow().watermark) < newest);
  await later(h, 30);
  assert.equal(Date.parse(doneRow().watermark), newest + 60_000);
  // An empty sweep moves nothing back.
  await later(h, 40);
  assert.equal(Date.parse(doneRow().watermark), newest + 60_000);

  // A tick after that is still copied, to the row and to everyone on it, and only there.
  const row = logRows(notion).find((item: any) => titleOf(item).startsWith("Classroom"));
  row.properties.Done = { id: "done", type: "checkbox", checkbox: true };
  row.last_edited_time = new Date(newest + 45 * 60_000).toISOString();
  await later(h, 50);
  assert.deepEqual(logOf(h, today).filter((item) => item.done === 1).map((item) => item.choreName), ["Classroom"]);
  assert.deepEqual([...new Set(live(h, today).filter((item) => item.done === 1).map((item) => item.choreName))], ["Classroom"]);
  assert.equal(live(h, today).filter((item) => item.done === 1).length, 2);
}));
