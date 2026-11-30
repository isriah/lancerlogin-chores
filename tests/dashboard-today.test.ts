// The words and rules of Today's chores, without a browser. All data is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import {
  assignmentLine, catalogueSummary, gatePill, channelText, choreLogLine, clockText, crewText, discordLine, groupAssignments, nextMeetingText,
  notCheckedIn, optionLabel, personCell, previewBlocks, previewStatus, replacementLine, rowAction, runPill, safeUrl, summaryTiles,
  timeRange, todayStage, unmatchedText, type Assignment, type Pass, type Preview, type Today,
} from "../src/dashboard/chores-today-model.ts";

const zone = "America/Los_Angeles";
// 2026-11-30 15:00 and 15:31 Pacific (UTC-8).
const at3 = Date.UTC(2026, 10, 30, 23, 0);
const at331 = Date.UTC(2026, 10, 30, 23, 31);

const pass = (overrides: Partial<Pass> = {}): Pass => ({
  status: "done", trigger: "schedule", ranAtMs: at3, skipReason: null,
  notion: { written: 15, total: 15, failed: 0, uncertain: 0 }, discord: { state: "sent", sentAtMs: at3 }, ...overrides,
});
const row = (overrides: Partial<Assignment> = {}): Assignment => ({
  id: "a1", choreId: "c1", choreName: "Classroom", choreUrl: "https://www.notion.so/classroom", slot: 1,
  memberId: "m1", memberName: "Test Student A", status: "assigned", checkedIn: true, done: false, noNotionAccount: false,
  replaces: null, canReassign: true, gate: null, canRelease: false, ...overrides,
});
const today = (overrides: Partial<Today> = {}): Today => ({
  date: "2026-11-30", weekday: "Monday, November 30", enabled: true, dryRun: false,
  meeting: { id: "meet1", title: "Build session", startsAt: "2026-11-30T22:00:00.000Z", endsAt: "2026-12-01T01:00:00.000Z" },
  nextMeeting: null, assignTime: "15:00", reassignTime: "15:30", timeZone: zone, gateMode: "off", assign: null, reassign: null,
  counts: { slots: 15, filled: 0, unfilled: 0, expected: 18, checkedIn: 9, done: 0, doneOf: 0 },
  chores: [{ id: "c1", name: "Classroom", area: "Classroom", peopleNeeded: 2, url: null }, { id: "c2", name: "Tool wall", area: null, peopleNeeded: 1, url: null }],
  assignments: [], unmatched: [], crewLabel: "Week crew, Nov 30 to Dec 6", channel: { id: "ch1", name: "chores" }, preview: null,
  notionProblem: null, canRunAssign: true, canRunReassign: false, ...overrides,
});

test("times read as the installation's clock: HH:MM settings, timestamps and meeting ranges", () => {
  assert.equal(clockText("15:00"), "3:00 PM");
  assert.equal(clockText("00:05"), "12:05 AM");
  assert.equal(clockText("12:30"), "12:30 PM");
  assert.equal(timeRange("2026-11-30T22:00:00.000Z", "2026-12-01T01:00:00.000Z", zone), "2:00 to 5:00 PM");
  assert.equal(timeRange("11:00", "13:00", zone), "11:00 AM to 1:00 PM");
});

test("the page moves from before, to assigned, to after the replacement, and shows no run on a day without a meeting", () => {
  assert.equal(todayStage(today({ meeting: null })), "off-day");
  assert.equal(todayStage(today()), "before");
  assert.equal(todayStage(today({ assign: pass() })), "assigned");
  assert.equal(todayStage(today({ assign: pass(), reassign: pass({ replaced: 2, unfilled: 1 }) })), "after");
  assert.equal(todayStage(today({ assign: pass({ status: "pending" }) })), "before");
});

test("before the assignment: the waiting pill, empty tiles and the scheduled lines", () => {
  const before = today();
  assert.deepEqual(runPill(before), { label: "Waiting for 3:00 PM", tone: "neutral" });
  assert.deepEqual(summaryTiles(before).map((tile) => tile.value), ["0 of 15", "9 of 18", "–"]);
  assert.equal(assignmentLine(before), "Runs at 3:00 PM");
  assert.equal(replacementLine(before), "Runs at 3:30 PM, once");
  assert.equal(choreLogLine(before), "Nothing yet");
  assert.deepEqual(discordLine(before), { text: "Posts to #chores at 3:00 PM", retry: null, preview: false });
  assert.equal(catalogueSummary(before.chores), "2 chores, 3 people needed");
});

test("assigned in dry-run: nothing written or posted, but the message can be previewed", () => {
  const preview: Preview = { title: "Chores – Mon Nov 30", lines: [], sentAtMs: null, reply: null };
  const dry = today({ dryRun: true, assign: pass({ notion: { written: 0, total: 15, failed: 0, uncertain: 0 }, discord: { state: "none", sentAtMs: null } }), counts: { slots: 15, filled: 15, unfilled: 0, expected: 18, checkedIn: 14, done: 0, doneOf: 15 }, preview, canRunAssign: false, canRunReassign: true });
  assert.deepEqual(runPill(dry), { label: "Assigned, dry-run", tone: "warning" });
  assert.deepEqual(summaryTiles(dry).map((tile) => tile.value), ["15 of 15", "14 of 18", "–"]);
  assert.equal(assignmentLine(dry), "Ran at 3:00 PM in dry-run");
  assert.equal(choreLogLine(dry), "Not written (dry-run): 15 rows would be created");
  assert.deepEqual(discordLine(dry), { text: "Not posted to #chores (dry-run)", retry: null, preview: true });
  assert.equal(previewStatus(dry), "Would post to #chores. Not sent: dry-run is on.");
});

test("dry-run counts only the rows a live run would write: one per filled slot, none for an unfilled one", () => {
  // The server reports no Notion rows in dry-run (every row is skipped), so the line must not fall back to every row on the page.
  const rows = Array.from({ length: 11 }, (_, index) => ({ id: `a${index}`, status: index < 7 ? "assigned" : "unfilled", memberId: index < 7 ? `m${index}` : null }));
  const dry = today({ dryRun: true, assign: pass({ notion: { written: 0, total: 0, failed: 0, uncertain: 0 }, discord: { state: "none", sentAtMs: null } }), counts: { slots: 11, filled: 7, unfilled: 4, expected: 7, checkedIn: 5, done: 0, doneOf: 7 }, assignments: rows as unknown as Today["assignments"] });
  assert.equal(choreLogLine(dry), "Not written (dry-run): 7 rows would be created");
});

test("after the replacement, live: both passes, Notion confirmed, the post and the reply", () => {
  const after = today({
    assign: pass(), reassign: pass({ ranAtMs: Date.UTC(2026, 10, 30, 23, 30), replaced: 2, unfilled: 1, notion: { written: 2, total: 2, failed: 0, uncertain: 0 }, discord: { state: "sent", sentAtMs: at331 } }),
    counts: { slots: 15, filled: 14, unfilled: 1, expected: 18, checkedIn: 14, done: 3, doneOf: 14 },
  });
  assert.deepEqual(runPill(after), { label: "Assigned and reassigned", tone: "success" });
  assert.deepEqual(summaryTiles(after).map((tile) => tile.value), ["14 of 15", "14 of 18", "3 of 14"]);
  assert.equal(replacementLine(after), "Ran at 3:30 PM: 2 replaced, 1 left unfilled");
  assert.equal(choreLogLine(after), "17 rows written, all confirmed");
  assert.equal(discordLine(after).text, "Posted to #chores at 3:00 PM; changes replied at 3:31 PM");
  assert.equal(replacementLine(today({ assign: pass(), reassign: pass({ replaced: 0, unfilled: 0, trigger: "manual" }) })), "Ran at 3:00 PM (run by hand): everyone assigned was checked in");
});

test("an unclear or failed Discord post offers Retry for that pass and is never resent on its own", () => {
  assert.deepEqual(discordLine(today({ assign: pass({ discord: { state: "uncertain", sentAtMs: null } }) })), { text: "Discord did not confirm the post to #chores", retry: "assign", preview: false });
  const reply = discordLine(today({ assign: pass(), reassign: pass({ discord: { state: "failed", sentAtMs: null } }) }));
  assert.equal(reply.retry, "reassign");
  assert.match(reply.text, /the reply with the changes failed/);
});

test("the channel's live name, or the chosen channel when Discord did not answer", () => {
  assert.equal(channelText({ id: "x", name: "chores" }), "#chores");
  assert.equal(channelText({ id: "x", name: null }), "the chosen channel");
  assert.equal(discordLine(today({ channel: { id: "x", name: null } })).text, "Posts to the chosen channel at 3:00 PM");
  assert.equal(discordLine(today({ channel: null })).text, "Not posting: no channel is chosen");
});

test("Notion rows written in part say how many, and which failed or were not confirmed", () => {
  assert.equal(choreLogLine(today({ assign: pass({ notion: { written: 12, total: 15, failed: 2, uncertain: 1 } }) })), "12 of 15 rows written, 2 failed, 1 not confirmed by Notion");
  assert.equal(choreLogLine(today({ assign: pass({ status: "delivering", notion: { written: 4, total: 15, failed: 0, uncertain: 0 } }) })), "4 of 15 rows written, still writing");
});

test("a skipped or failed pass says why", () => {
  assert.equal(assignmentLine(today({ assign: pass({ status: "skipped", skipReason: "Notion writes are paused." }) })), "Skipped: Notion writes are paused.");
  assert.deepEqual(runPill(today({ assign: pass({ status: "failed" }) })), { label: "Assignment failed", tone: "error" });
});

test("a day without a meeting names the next one", () => {
  assert.equal(nextMeetingText(today({ meeting: null, nextMeeting: { date: "2026-12-01", label: "Tuesday, December 1", title: "Build session", startsAt: "2026-12-01T22:00:00.000Z" } })), "Build session at 2:00 PM. Chores will be picked at 3:00 PM.");
  assert.equal(nextMeetingText(today({ meeting: null })), "No required meeting in the next 14 days.");
});

test("assignments group by chore in the Worker's order, with the replaced, replacement and unfilled rows reading plainly", () => {
  const rows = [
    row(), row({ id: "a2", memberId: "m2", memberName: "Test Student B", slot: 2 }),
    row({ id: "a3", choreId: "c2", choreName: "GX ramp", memberName: "Test Student D", status: "reassigned", checkedIn: false, canReassign: false }),
    row({ id: "a4", choreId: "c2", choreName: "GX ramp", memberName: "Test Student P", status: "replacement", replaces: "Test Student D" }),
    row({ id: "a5", choreId: "c3", choreName: "Whiteboards", memberId: null, memberName: null, status: "unfilled", checkedIn: null, replaces: "Test Student O" }),
  ];
  const groups = groupAssignments(rows);
  assert.deepEqual(groups.map((group) => [group.choreName, group.rows.length]), [["Classroom", 2], ["GX ramp", 2], ["Whiteboards", 1]]);
  const after = today({ assignments: rows, assign: pass(), reassign: pass({ ranAtMs: Date.UTC(2026, 10, 30, 23, 30) }) });
  assert.deepEqual(personCell(rows[2]!, after), { name: "Test Student D", struck: true, muted: false, sub: "Not checked in at 3:30 PM" });
  assert.equal(personCell(rows[3]!, after).sub, "Replaces Test Student D today");
  assert.deepEqual(personCell(rows[4]!, after), { name: "No one left to replace Test Student O", struck: false, muted: true, sub: null });
  assert.equal(rowAction(rows[2]!), undefined);
  assert.deepEqual(rowAction(rows[4]!), { label: "Fill", ariaLabel: "Fill Whiteboards" });
  assert.deepEqual(rowAction(rows[0]!), { label: "Reassign", ariaLabel: "Reassign Classroom from Test Student A" });
  assert.equal(crewText(after), "Week crew, Nov 30 to Dec 6. Replacements are for today only.");
  assert.equal(notCheckedIn([...rows, row({ id: "a6", checkedIn: false })]), 1, "only live holders who are not checked in count");
});

test("members with no Notion account are named once, in singular or plural", () => {
  assert.equal(unmatchedText(today()), undefined);
  assert.match(unmatchedText(today({ unmatched: [{ memberId: "m6", name: "Test Student F" }] }))!, /^1 member assigned today has no Notion account, so their Chore log row has no Person: Test Student F\.$/);
  assert.match(unmatchedText(today({ unmatched: [{ memberId: "m6", name: "Test Student F" }, { memberId: "m14", name: "Test Student N" }] }))!, /^2 members .* rows have no Person: Test Student F, Test Student N\.$/);
});

test("the reassign select labels the suggestion and each member's days", () => {
  const suggested = { memberId: "p", name: "Test Student P", days: 5 };
  assert.equal(optionLabel(suggested, suggested), "Test Student P (suggested) · 5 days");
  assert.equal(optionLabel({ memberId: "u", name: "Test Student U", days: 1 }, suggested), "Test Student U · 1 day");
});

test("the Discord preview renders mentions, plain names and chore links, and the reply's changes", () => {
  const preview: Preview = {
    title: "Chores – Mon Nov 30",
    lines: [
      { choreName: "Sweep pit", url: "https://www.notion.so/sweep", people: [{ name: "Test Student E", mention: true }, { name: "Test Student F", mention: false }], unfilled: 0 },
      { choreName: "Classroom", url: null, people: [{ name: "Test Student A", mention: true }, { name: "Test Student B", mention: true }], unfilled: 0 },
      { choreName: "Whiteboards", url: null, people: [], unfilled: 1 },
    ],
    sentAtMs: at3,
    reply: { sentAtMs: at331, changes: [{ choreName: "GX ramp", replacement: { name: "Test Student P", mention: true }, replaces: "Test Student D" }], unfilled: [{ choreName: "Whiteboards", count: 1 }] },
  };
  const blocks = previewBlocks(preview, zone, false);
  const flat = (segments: readonly { text: string }[]) => segments.map((segment) => segment.text).join("");
  assert.equal(blocks[0]!.heading, "Chores – Mon Nov 30");
  assert.equal(flat(blocks[0]!.lines[0]!), "• Sweep pit – @Test Student E, Test Student F");
  assert.equal(flat(blocks[0]!.lines[1]!), "• Classroom – @Test Student A @Test Student B");
  assert.equal(flat(blocks[0]!.lines[2]!), "• Whiteboards – 1 unfilled");
  assert.deepEqual(blocks[0]!.lines[0]![1], { kind: "link", text: "Sweep pit", url: "https://www.notion.so/sweep" });
  assert.deepEqual(blocks[0]!.lines[0]![3], { kind: "mention", text: "@Test Student E" });
  assert.equal(blocks[1]!.heading, "Reply at 3:31 PM");
  assert.deepEqual(blocks[1]!.lines.map(flat), ["• GX ramp: @Test Student P replaces Test Student D", "Unfilled: Whiteboards (1)"]);
  assert.equal(previewStatus(today({ preview })), "Posted to #chores at 3:00 PM.");
});

test("hostile text stays text: only web links open, and names are never markup", () => {
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeUrl("not a url"), null);
  assert.equal(safeUrl("https://www.notion.so/x"), "https://www.notion.so/x");
  const blocks = previewBlocks({ title: "<b>x</b>", lines: [{ choreName: "<img src=x onerror=alert(1)>", url: "javascript:alert(1)", people: [{ name: "<script>", mention: true }], unfilled: 0 }], sentAtMs: null, reply: null }, zone, true);
  assert.deepEqual(blocks[0]!.lines[0]![1], { kind: "text", text: "<img src=x onerror=alert(1)>" }, "a chore with an unsafe link is shown as text");
  assert.deepEqual(blocks[0]!.lines[0]![3], { kind: "mention", text: "@<script>" });
});

test("the kiosk gate's pill: released wins over blocked, in the installation's time zone", () => {
  assert.equal(gatePill({ gate: null }, zone), undefined);
  assert.equal(gatePill({ gate: { blockedMs: null, releasedMs: null } }, zone), undefined);
  const blocked = Date.UTC(2026, 10, 30, 23, 52);
  assert.deepEqual(gatePill({ gate: { blockedMs: blocked, releasedMs: null } }, zone), { label: "Blocked at check-out " + new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(blocked), tone: "warning" });
  assert.equal(gatePill({ gate: { blockedMs: blocked, releasedMs: blocked + 60_000 } }, zone)?.tone, "success");
  assert.match(gatePill({ gate: { blockedMs: blocked, releasedMs: blocked + 60_000 } }, zone)!.label, /^Released at /);
});
