// The words and rules of the new Chores settings cards, without a browser. All data is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import {
  addLabel, addPrompt, availableLabels, cardBody, channelGroups, chips, removeLabel, reportingStartText, savedChannelLabel, savedKey,
  joinOffset, meetingExample, offsetProblem, scheduleProblem, scheduleTip, splitOffset, timeZoneName, weekText, type Label, type Settings,
} from "../src/dashboard/chores-settings-model.ts";

const settings = (overrides: Partial<Settings> = {}): Settings => ({
  enabled: true, revision: 7, assignTime: "15:00", reassignTime: "15:30", period: "week", discordChannelId: null,
  scheduleMode: "fixed", assignOffsetMinutes: -30, reassignOffsetMinutes: 30, nextMeeting: null, weekMeetings: [], catalog: { readMs: null, failed: false, activeChores: 0 }, kioskNotice: true, gateMode: "off",
  excludedLabelIds: ["l-exempt"], teamLabelIds: ["l-cad"], pairTeams: true, reportingStartDate: "2026-09-07", timeZone: "America/Los_Angeles", ...overrides,
});
const labels: Label[] = [
  { id: "l-cad", name: "CAD", active: true },
  { id: "l-exempt", name: "Chores exempt", active: true },
  { id: "l-business", name: "Business", active: true },
  { id: "l-old", name: "Alumni", active: false },
];

test("each card sends only its own fields with the shared revision", () => {
  const draft = { enabled: false, scheduleMode: "meeting", assignTime: "16:00", reassignTime: "16:30", assignOffsetMinutes: -15, reassignOffsetMinutes: 45, period: "day", discordChannelId: "ch1", excludedLabelIds: [], teamLabelIds: [] };
  assert.deepEqual(cardBody("schedule", 7, draft), { revision: 7, scheduleMode: "meeting", assignTime: "16:00", reassignTime: "16:30", assignOffsetMinutes: -15, reassignOffsetMinutes: 45, period: "day" });
  assert.deepEqual(cardBody("discord", 7, draft), { revision: 7, discordChannelId: "ch1" });
  assert.deepEqual(cardBody("who", 7, { ...draft, pairTeams: false }), { revision: 7, excludedLabelIds: [], teamLabelIds: [], pairTeams: false });
  assert.deepEqual(cardBody("chores", 7, draft), { revision: 7, enabled: false });
  assert.deepEqual(cardBody("kiosk", 7, { ...draft, kioskNotice: false, gateMode: "block" }), { revision: 7, kioskNotice: false, gateMode: "block" });
});

test("a save in one card leaves another card's unsaved edits alone", () => {
  assert.equal(savedKey("schedule", settings()), savedKey("schedule", settings({ revision: 8, discordChannelId: "ch1" })));
  assert.notEqual(savedKey("schedule", settings()), savedKey("schedule", settings({ assignTime: "15:10" })));
});

test("the replacement time must be later than the assignment time", () => {
  assert.equal(scheduleProblem("15:00", "15:30"), undefined);
  assert.deepEqual(scheduleProblem("15:30", "15:30"), { field: "reassignTime", text: "The replacement time must be later than the assignment time, 3:30 PM." });
  assert.equal(scheduleProblem("16:00", "15:30")?.field, "reassignTime");
  assert.equal(scheduleProblem("", "15:30")?.field, "assignTime");
});

test("the schedule names Attendance's reporting start date, or all history without one, and the time zone in words", () => {
  assert.equal(reportingStartText("2026-09-07"), "Fair picking counts each member's chores since Attendance's reporting start date, September 7, 2026.");
  assert.match(reportingStartText(null), /all history/);
  assert.equal(timeZoneName("America/Los_Angeles"), "Pacific Time");
  assert.equal(timeZoneName("Not/A_Zone"), "Not/A_Zone");
});

test("labels: one list only, archived labels not offered, a deleted label kept as a removable note", () => {
  const lists = { excludedLabelIds: ["l-exempt", "l-gone"], teamLabelIds: ["l-cad", "l-old"] };
  assert.deepEqual(availableLabels(labels, lists.excludedLabelIds, lists.teamLabelIds).map((label) => label.name), ["Business"]);
  assert.equal(addPrompt(1), "Add a label (1 available)…");
  assert.equal(addPrompt(0), "Every label is already chosen");
  assert.deepEqual(chips(lists.excludedLabelIds, labels), [
    { id: "l-exempt", name: "Chores exempt", missing: false, archived: false },
    { id: "l-gone", name: "Deleted label", missing: true, archived: false },
  ]);
  assert.deepEqual(chips(lists.teamLabelIds, labels).map((chip) => [chip.name, chip.archived]), [["Alumni", true], ["CAD", false]]);
  const moved = addLabel(lists, "teamLabelIds", "l-exempt");
  assert.deepEqual(moved, { excludedLabelIds: ["l-gone"], teamLabelIds: ["l-cad", "l-old", "l-exempt"] });
  assert.deepEqual(removeLabel(lists, "excludedLabelIds", "l-gone").excludedLabelIds, ["l-exempt"]);
});

test("Discord channels group under their categories in Discord's order, and a saved channel no longer visible says so", () => {
  const channels = [
    { id: "1", name: "general", category: null },
    { id: "2", name: "chores", category: "Shop" },
    { id: "3", name: "announcements", category: null },
    { id: "4", name: "build-season", category: "Shop" },
  ];
  assert.deepEqual(channelGroups(channels), [
    { category: null, channels: [{ id: "1", label: "#general" }, { id: "3", label: "#announcements" }] },
    { category: "Shop", channels: [{ id: "2", label: "#chores" }, { id: "4", label: "#build-season" }] },
  ]);
  assert.equal(savedChannelLabel("2", channels), "#chores");
  assert.equal(savedChannelLabel("9", channels), "The saved channel (no longer visible to the bot)");
  assert.equal(savedChannelLabel("9", undefined), "The saved channel");
});

test("meeting-relative offsets: minutes and before or after, the replacement after the assignment", () => {
  assert.deepEqual(splitOffset(-30), { minutes: 30, after: false });
  assert.deepEqual(splitOffset(45), { minutes: 45, after: true });
  assert.deepEqual(splitOffset(0), { minutes: 0, after: true });
  assert.equal(joinOffset(30, false), -30);
  assert.equal(joinOffset(30, true), 30);
  assert.equal(offsetProblem({ minutes: 30, after: false }, { minutes: 30, after: true }), undefined);
  assert.equal(offsetProblem({ minutes: 30, after: false }, { minutes: 10, after: false }), undefined, "10 before comes after 30 before");
  assert.equal(offsetProblem({ minutes: 10, after: false }, { minutes: 30, after: false })?.field, "reassignOffsetMinutes");
  assert.equal(offsetProblem({ minutes: 15, after: true }, { minutes: 15, after: true })?.field, "reassignOffsetMinutes");
  assert.equal(offsetProblem({ minutes: Number.NaN, after: false }, { minutes: 30, after: true })?.field, "assignOffsetMinutes");
  assert.equal(offsetProblem({ minutes: 30, after: false }, { minutes: 721, after: true })?.field, "reassignOffsetMinutes");
  assert.equal(offsetProblem({ minutes: 2.5, after: false }, { minutes: 30, after: true })?.field, "assignOffsetMinutes");
});

test("the Schedule tooltip names the time zone and the next meeting's times", () => {
  assert.match(scheduleTip("America/Los_Angeles"), /Pacific Time/);
  assert.match(scheduleTip("America/Los_Angeles"), /up to 5 minutes/);
  const next = { date: "2026-11-30", label: "Monday, November 30", title: "Test build session", startsAt: "2026-12-01T01:00:00.000Z" };
  assert.equal(meetingExample(next, -30, 30, "America/Los_Angeles"), "Next meeting: Test build session, Monday, November 30 at 5:00 PM. Chores are assigned at 4:30 PM and absent members replaced at 5:30 PM.");
  // Held inside the day, as the job holds them.
  const late = { ...next, startsAt: "2026-12-01T07:45:00.000Z" };
  assert.match(meetingExample(late, -30, 60, "America/Los_Angeles")!, /assigned at 11:15 PM and absent members replaced at 11:55 PM/);
  assert.equal(meetingExample(null, -30, 30, "America/Los_Angeles"), undefined);
});

test("the Schedule card previews this week's meeting days in the installation's time zone", () => {
  const zone = "America/Los_Angeles";
  const week = [
    { date: "2026-12-01", title: "Test build session", startsAt: "2026-12-02T00:00:00.000Z" },
    { date: "2026-12-03", title: "Test outreach prep", startsAt: "2026-12-03T23:30:00.000Z" },
    { date: "2026-12-05", title: "Test Saturday build", startsAt: "2026-12-05T17:00:00.000Z" },
  ];
  assert.equal(weekText(week, true, zone), "This week, chores run for Tue, Dec 1 (Test build session, 4:00 PM), Thu, Dec 3 (Test outreach prep, 3:30 PM) and Sat, Dec 5 (Test Saturday build, 9:00 AM).");
  assert.equal(weekText(week.slice(0, 1), true, zone), "This week, chores run for Tue, Dec 1 (Test build session, 4:00 PM).");
  assert.equal(weekText(week.slice(0, 1), false, zone), "This week, chores run for Tue, Dec 1 (Test build session, 4:00 PM). Chores is off, so none of them get chores until it's switched on.");
  assert.equal(weekText([], true, zone), "No required meetings are left this week, so no chores run until next week.");
  assert.equal(weekText(null, true, zone), "Attendance is unavailable, so this week's meetings can't be shown.");
});

test("the Chores card says when the Chores database was last read, and what Refresh from Notion found", async () => {
  const { catalogText, refreshText } = await import("../src/dashboard/chores-settings-model.ts");
  const now = Date.UTC(2026, 11, 2, 18);
  assert.equal(catalogText({ readMs: null, failed: false, activeChores: 0 }, now), "The Chores database hasn't been read from Notion yet.");
  assert.equal(catalogText({ readMs: now - 2 * 3_600_000, failed: false, activeChores: 9 }, now), "Chores database read 2 hours ago · 9 active chores. Only chores with Active ticked are used.");
  assert.equal(catalogText({ readMs: now - 20_000, failed: false, activeChores: 1 }, now), "Chores database read just now · 1 active chore. Only chores with Active ticked are used.");
  assert.equal(catalogText({ readMs: now - 5 * 60_000, failed: true, activeChores: 9 }, now), "Chores couldn't read the Chores database from Notion 5 minutes ago. It tries again every 15 minutes.");
  assert.equal(refreshText({ result: "read", catalog: { readMs: now, failed: false, activeChores: 10 } }).text, "Chore list refreshed: 10 active chores.");
  assert.equal(refreshText({ result: "failed", catalog: { readMs: now, failed: true, activeChores: 9 } }).tone, "error");
});
