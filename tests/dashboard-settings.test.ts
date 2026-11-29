// The words and rules of the new Chores settings cards, without a browser. All data is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import {
  addLabel, addPrompt, availableLabels, cardBody, channelGroups, chips, removeLabel, reportingStartText, savedChannelLabel, savedKey,
  scheduleProblem, timeZoneName, type Label, type Settings,
} from "../src/dashboard/chores-settings-model.ts";

const settings = (overrides: Partial<Settings> = {}): Settings => ({
  enabled: true, dryRun: true, revision: 7, assignTime: "15:00", reassignTime: "15:30", period: "week", discordChannelId: null,
  excludedLabelIds: ["l-exempt"], teamLabelIds: ["l-cad"], reportingStartDate: "2026-09-07", timeZone: "America/Los_Angeles", ...overrides,
});
const labels: Label[] = [
  { id: "l-cad", name: "CAD", active: true },
  { id: "l-exempt", name: "Chores exempt", active: true },
  { id: "l-business", name: "Business", active: true },
  { id: "l-old", name: "Alumni", active: false },
];

test("each card sends only its own fields with the shared revision", () => {
  const draft = { enabled: false, dryRun: false, assignTime: "16:00", reassignTime: "16:30", period: "day", discordChannelId: "ch1", excludedLabelIds: [], teamLabelIds: [] };
  assert.deepEqual(cardBody("schedule", 7, draft), { revision: 7, assignTime: "16:00", reassignTime: "16:30", period: "day" });
  assert.deepEqual(cardBody("discord", 7, draft), { revision: 7, discordChannelId: "ch1" });
  assert.deepEqual(cardBody("who", 7, draft), { revision: 7, excludedLabelIds: [], teamLabelIds: [] });
  assert.deepEqual(cardBody("chores", 7, draft), { revision: 7, enabled: false, dryRun: false });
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
