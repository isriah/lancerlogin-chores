// The words of the Preview chores dialog, without a browser. All data is synthetic.
import test from "node:test";
import assert from "node:assert/strict";
import { choreSub, emptyText, hasTeamTags, notPickedText, previewIntro, previewTiles, shortText, showTeams, type Preview } from "../src/dashboard/chores-preview-model.ts";

const preview = (overrides: Partial<Preview> = {}): Preview => ({
  meeting: { date: "2026-12-01", title: "Test build session", startsAt: "2026-12-02T00:00:00.000Z" }, empty: null, timeZone: "America/Los_Angeles", pairTeams: true, expected: 5,
  chores: [
    { choreId: "c1", name: "Sweep the shop floor", area: "Shop", url: null, peopleNeeded: 2, slots: [{ memberId: "m-a", name: "Test Student A", teams: ["Mechanical"] }, { memberId: "m-b", name: "Test Student B", teams: ["Programming"] }] },
    { choreId: "c2", name: "Wipe down the CNC", area: null, url: null, peopleNeeded: 2, slots: [{ memberId: "m-c", name: "Test Student C", teams: [] }, { memberId: null, name: null, teams: [] }] },
    { choreId: "c3", name: "Tool wall check", area: "Shop", url: null, peopleNeeded: 1, slots: [{ memberId: "m-d", name: "Test Student D", teams: ["Mechanical"] }] },
  ],
  excluded: [{ name: "Test Student E", labels: ["Chores exempt"] }], unpicked: [], ...overrides,
});

test("the intro names the meeting in the installation's time zone and that nothing is saved", () => {
  assert.equal(previewIntro(preview()), "If chores ran now for Test build session, Tue, Dec 1 at 4:00 PM, with all 5 expected members checked in. Nothing is saved, written to Notion or posted to Discord.");
  assert.equal(previewIntro(preview({ expected: 1 })).includes("all 1 expected member checked in"), true);
});

test("totals, the chore line, a chore short of people, and where team tags show", () => {
  assert.deepEqual(previewTiles(preview()), [{ label: "Places filled", value: "4 of 5" }, { label: "Members picked", value: "4 of 5" }, { label: "No chore", value: "1" }]);
  const [sweep, cnc, wall] = preview().chores;
  assert.equal(choreSub(sweep!), "Shop · 2 people");
  assert.equal(choreSub(cnc!), "2 people");
  assert.equal(choreSub(wall!), "Shop · 1 person");
  assert.equal(shortText(cnc!), "1 of 2 filled");
  assert.equal(shortText(sweep!), undefined);
  assert.equal(showTeams(preview(), sweep!), true);
  assert.equal(showTeams(preview(), wall!), false, "a one-person chore has no pairing");
  assert.equal(showTeams(preview({ pairTeams: false }), sweep!), false, "pairing off");
  assert.equal(hasTeamTags(preview()), true);
  assert.equal(hasTeamTags(preview({ pairTeams: false })), false, "no note when pairing is off");
  const untagged = preview({ chores: preview().chores.map((chore) => ({ ...chore, slots: chore.slots.map((slot) => ({ ...slot, teams: [] })) })) });
  assert.equal(hasTeamTags(untagged), false, "no note when no team labels are set");
});

test("who wasn't picked, grouped by the labels that left them out", () => {
  assert.equal(notPickedText(preview()), "Test Student E has the Chores exempt label.");
  assert.equal(notPickedText(preview({ excluded: [{ name: "Test Student E", labels: ["Chores exempt"] }, { name: "Test Student F", labels: ["Chores exempt"] }, { name: "Test Mentor G", labels: ["Mentor", "Chores exempt"] }], unpicked: ["Test Student H", "Test Student I"] })),
    "Test Student E and Test Student F have the Chores exempt label. Test Mentor G has the Mentor and Chores exempt labels. Test Student H and Test Student I get no chore: every place is filled.");
  assert.equal(notPickedText(preview({ excluded: [], unpicked: [] })), undefined);
});

test("nothing to preview", () => {
  assert.equal(emptyText(preview({ empty: "no_meeting", meeting: null })), "No required meeting in the next 7 days, so there's nothing to preview.");
  assert.equal(emptyText(preview({ empty: "catalog_unread" })), "Chores hasn't read the Chores database from Notion yet. It does within a few minutes of setup; try again shortly.");
  assert.ok(emptyText(preview({ empty: "catalog_error" })).startsWith("Chores couldn't read the Chores database from Notion just now."));
  assert.equal(emptyText(preview({ empty: "no_chores" })), "No active chore in the Chores database runs on Tue, Dec 1, so there's nothing to preview.");
});
