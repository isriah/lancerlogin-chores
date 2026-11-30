// The picking engine: fairness, seeded ties, team mix, shortfall, week crew reuse, day mode and the replacement pass.
import test from "node:test";
import assert from "node:assert/strict";
import { pickingOrder } from "../src/ledger.ts";
import { planAssignment, planReplacement, planReshuffle, replacementOptions, seededTieBreak, type Candidate, type CrewHolder, type LiveHolding, type Slot } from "../src/pick.ts";

const person = (letter: string, teams: string[] = []): Candidate => ({ memberId: `m-${letter.toLowerCase()}`, name: `Test Student ${letter}`, teamLabelIds: teams });
const slot = (choreId: string, n = 1): Slot => ({ choreId, choreName: `Test Chore ${choreId}`, slot: n });
const days = (entries: Record<string, number>) => new Map(Object.entries(entries));
const who = (slots: { memberId: string | null }[]) => slots.map((item) => item.memberId);
const holding = (assignmentId: string, choreId: string, n: number, memberId: string | null, status: LiveHolding["status"] = "assigned"): LiveHolding =>
  ({ assignmentId, choreId, choreName: `Test Chore ${choreId}`, slot: n, memberId, memberName: memberId ? `Name of ${memberId}` : null, status });

const A = person("A"), B = person("B"), C = person("C"), D = person("D"), E = person("E"), F = person("F");

test("fewest assigned days go first, and nobody gets two chores", () => {
  const result = planAssignment({
    slots: [slot("c1"), slot("c2")], eligible: [A, B, C], assignedDays: days({ "m-a": 3, "m-c": 1 }), crew: [], seed: "s",
  });
  assert.deepEqual(who(result.slots), ["m-b", "m-c"]);
  assert.deepEqual(result.slots.map((item) => item.status), ["assigned", "assigned"]);
  assert.equal(result.slots[0]!.memberName, "Test Student B");
  assert.equal(result.slots[0]!.choreName, "Test Chore c1");
});

test("slots nobody can fill are unfilled", () => {
  const result = planAssignment({ slots: [slot("c1"), slot("c2"), slot("c3")], eligible: [A, B], assignedDays: new Map(), crew: [], seed: "s" });
  assert.deepEqual(result.slots.map((item) => item.status), ["assigned", "assigned", "unfilled"]);
  assert.equal(result.slots[2]!.memberId, null);
  assert.equal(result.slots[2]!.memberName, null);
  assert.equal(new Set(who(result.slots).filter(Boolean)).size, 2, "each member at most once");
  assert.deepEqual(result.newCrew.map((row) => row.choreId), ["c1", "c2"], "an unfilled slot gets no crew row");
});

test("ties are broken by the seed: same seed same result, another seed can differ", () => {
  const tie = seededTieBreak("2026-11-30");
  assert.equal(tie("m-a"), seededTieBreak("2026-11-30")("m-a"));
  assert.notEqual(tie("m-a"), tie("m-b"));
  const run = (seed: string) => who(planAssignment({ slots: [slot("c1"), slot("c2")], eligible: [A, B, C, D, E, F], assignedDays: new Map(), crew: [], seed }).slots);
  assert.deepEqual(run("seed-1"), run("seed-1"));
  const results = new Set(Array.from({ length: 20 }, (_, index) => run(`seed-${index}`).join(",")));
  assert.ok(results.size > 1, "different seeds give different picks");
  // The order is exactly pickingOrder with the seeded tie-break.
  const expected = pickingOrder(["m-a", "m-b", "m-c", "m-d", "m-e", "m-f"], new Map(), seededTieBreak("seed-3")).slice(0, 2);
  assert.deepEqual(run("seed-3"), expected);
});

test("team mix: a chore's second slot prefers someone from another team, else the next in order", () => {
  const x1 = person("A", ["team-x"]), x2 = person("B", ["team-x"]), y = person("C", ["team-y"]);
  const order = days({ "m-a": 0, "m-b": 1, "m-c": 2 });
  const mixed = planAssignment({ slots: [slot("c1", 1), slot("c1", 2), slot("c2")], eligible: [x1, x2, y], assignedDays: order, crew: [], seed: "s" });
  assert.deepEqual(who(mixed.slots), ["m-a", "m-c", "m-b"], "Test Student C (team Y) skips ahead of B (team X)");
  // The first slot of a chore never applies team mix.
  const firstSlots = planAssignment({ slots: [slot("c1"), slot("c2")], eligible: [x1, x2, y], assignedDays: order, crew: [], seed: "s" });
  assert.deepEqual(who(firstSlots.slots), ["m-a", "m-b"]);
  // Nobody from another team: the assignment goes ahead in order.
  const fallback = planAssignment({ slots: [slot("c1", 1), slot("c1", 2)], eligible: [x1, x2], assignedDays: order, crew: [], seed: "s" });
  assert.deepEqual(who(fallback.slots), ["m-a", "m-b"]);
  // Members with no team label are one "no team" group; a labelled member differs from them.
  const unlabelled = planAssignment({ slots: [slot("c1", 1), slot("c1", 2)], eligible: [A, B, person("C", ["team-x"])], assignedDays: order, crew: [], seed: "s" });
  assert.deepEqual(who(unlabelled.slots), ["m-a", "m-c"]);
  // Sharing any one team label is not different.
  const overlap = planAssignment({ slots: [slot("c1", 1), slot("c1", 2)], eligible: [person("A", ["team-x"]), person("B", ["team-x", "team-y"]), person("C", ["team-y"])], assignedDays: order, crew: [], seed: "s" });
  assert.deepEqual(who(overlap.slots), ["m-a", "m-c"]);
});

test("week mode keeps the saved crew, covers an ineligible holder for today only, and adds a crew row for a new chore", () => {
  const crew: CrewHolder[] = [
    { choreId: "c1", slot: 1, memberId: "m-c", memberName: "Test Student C" },
    { choreId: "c2", slot: 1, memberId: "m-z", memberName: "Test Student Z" }, // no longer eligible
  ];
  const result = planAssignment({
    slots: [slot("c1"), slot("c2"), slot("c3")], eligible: [A, B, C], assignedDays: days({ "m-a": 0, "m-b": 1, "m-c": 9 }), crew, seed: "s",
  });
  assert.deepEqual(who(result.slots), ["m-c", "m-a", "m-b"], "C keeps the crew slot despite the most days");
  assert.deepEqual(result.newCrew, [{ choreId: "c3", slot: 1, memberId: "m-b", memberName: "Test Student B" }],
    "the stand-in for Z is today only; the chore with no crew row gets a week-long holder");
});

test("a crew holder is never picked again for another slot, even one listed before theirs", () => {
  const crew: CrewHolder[] = [{ choreId: "c2", slot: 1, memberId: "m-a", memberName: "Test Student A" }];
  const result = planAssignment({ slots: [slot("c1"), slot("c2")], eligible: [A, B], assignedDays: new Map([["m-a", 0], ["m-b", 5]]), crew, seed: "s" });
  assert.deepEqual(who(result.slots), ["m-b", "m-a"]);
  assert.deepEqual(result.newCrew, [{ choreId: "c1", slot: 1, memberId: "m-b", memberName: "Test Student B" }]);
});

test("day mode (no crew) picks everyone fresh and returns them as the day's crew", () => {
  const result = planAssignment({ slots: [slot("c1"), slot("c2")], eligible: [A, B, C], assignedDays: days({ "m-a": 2, "m-b": 1, "m-c": 0 }), crew: [], seed: "s" });
  assert.deepEqual(who(result.slots), ["m-c", "m-b"]);
  assert.deepEqual(result.newCrew.map((row) => [row.choreId, row.memberId]), [["c1", "m-c"], ["c2", "m-b"]]);
});

test("replacement keeps present holders, replaces absent ones, and leaves unfilled slots unfilled", () => {
  const holdings = [
    holding("h1", "c1", 1, "m-a"),                       // present: kept
    holding("h2", "c2", 1, "m-b"),                       // absent: replaced
    holding("h3", "c3", 1, null, "unfilled"),            // stays unfilled
    holding("h4", "c4", 1, "m-c", "replacement"),        // absent replacement holder: replaced again
    holding("h5", "c5", 1, "m-d"),                       // absent, nobody left: unfilled
  ];
  const input = {
    holdings, present: new Set(["m-a", "m-e", "m-f", "m-x"]),
    eligible: [A, B, C, D, E, F, person("G")],            // G is eligible but not checked in; X is checked in but not eligible
    assignedDays: days({ "m-a": 0, "m-e": 2, "m-f": 3, "m-g": 0 }), seed: "s",
  };
  assert.deepEqual(planReplacement(input), [
    { assignmentId: "h1", outcome: "kept", replacement: null },
    { assignmentId: "h2", outcome: "replaced", replacement: { memberId: "m-e", name: "Test Student E" } },
    { assignmentId: "h3", outcome: "unfilled", replacement: null },
    { assignmentId: "h4", outcome: "replaced", replacement: { memberId: "m-f", name: "Test Student F" } },
    { assignmentId: "h5", outcome: "unfilled", replacement: null },
  ]);
  assert.deepEqual(planReplacement(input), planReplacement(input), "same inputs, same plan");
});

test("a present member who already holds a chore today is not a replacement", () => {
  const holdings = [holding("h1", "c1", 1, "m-a"), holding("h2", "c2", 1, "m-b"), holding("h3", "c3", 1, "m-c", "replacement")];
  const plan = planReplacement({
    holdings, present: new Set(["m-a", "m-c", "m-d"]), eligible: [A, B, C, D], assignedDays: days({ "m-a": 0, "m-c": 0, "m-d": 4 }), seed: "s",
  });
  assert.deepEqual(plan.map((item) => item.replacement?.memberId ?? item.outcome), ["kept", "m-d", "kept"]);
});

test("replacement applies team mix against the present holders on the chore", () => {
  const holdings = [holding("h1", "c1", 1, "m-a"), holding("h2", "c1", 2, "m-b")];
  const plan = planReplacement({
    holdings, present: new Set(["m-a", "m-e", "m-f"]),
    eligible: [person("A", ["team-x"]), person("B", ["team-y"]), person("E", ["team-x"]), person("F", ["team-y"])],
    assignedDays: days({ "m-e": 0, "m-f": 5 }), seed: "s",
  });
  assert.deepEqual(plan[1], { assignmentId: "h2", outcome: "replaced", replacement: { memberId: "m-f", name: "Test Student F" } });
});

test("replacement options: present, eligible, no chore today, fewest days first; the first is the suggestion", () => {
  const holdings = [holding("h1", "c1", 1, "m-a"), holding("h2", "c2", 1, "m-b"), holding("h3", "c3", 1, null, "unfilled")];
  const input = {
    holdings, present: new Set(["m-a", "m-c", "m-d", "m-e", "m-f", "m-x"]),
    eligible: [A, B, C, D, E, F, person("G")],
    assignedDays: days({ "m-a": 0, "m-c": 4, "m-d": 1, "m-e": 1 }), seed: "s",
  };
  const options = replacementOptions(input);
  assert.deepEqual(options.map((option) => option.memberId), ["m-f", ...pickingOrder(["m-d", "m-e"], new Map(), seededTieBreak("s")), "m-c"]);
  assert.deepEqual(options[0], { memberId: "m-f", name: "Test Student F", days: 0 });
  assert.equal(options.at(-1)!.days, 4);
  // The suggestion is the member the replacement pass would pick for a slot with nobody else on its chore.
  const plan = planReplacement({ ...input, holdings: [holding("h1", "c1", 1, "m-a"), holding("h9", "c9", 1, "m-b")] });
  assert.equal(plan[1]!.replacement?.memberId, options[0]!.memberId);
});

test("reshuffle: members without a chore go first, holders fill the rest, Done holders stay and absent members aren't picked", () => {
  const holdings = [holding("h1", "c1", 0, "m-a"), holding("h2", "c2", 0, "m-b"), holding("h3", "c3", 0, "m-c"), holding("h4", "c4", 0, null, "unfilled")];
  const present = new Set(["m-a", "m-b", "m-c", "m-d", "m-e"]);
  const plan = planReshuffle({ holdings, present, eligible: [A, B, C, D, E, F], assignedDays: days({ "m-d": 5 }), seed: "s", kept: new Set(["h3"]) });
  const byId = new Map(plan.map((item) => [item.assignmentId, item]));
  assert.equal(byId.get("h3")!.outcome, "kept", "C's chore is Done");
  const picked = plan.filter((item) => item.replacement).map((item) => item.replacement!.memberId);
  // Three slots move; D and E have no chore and go first (D despite more days), then one of A and B. F isn't checked in.
  assert.equal(plan.filter((item) => item.outcome !== "kept" || item.assignmentId !== "h3").length, 3);
  assert.ok(picked.includes("m-d") && picked.includes("m-e"));
  assert.ok(!picked.includes("m-f") && !picked.includes("m-c"));
  assert.equal(new Set(picked).size, picked.length, "nobody gets two chores");
});

test("reshuffle: with too few members checked in, slots go unfilled; a holder drawing their own slot is kept", () => {
  const holdings = [holding("h1", "c1", 0, "m-a"), holding("h2", "c2", 0, "m-b")];
  const plan = planReshuffle({ holdings, present: new Set(["m-a"]), eligible: [A, B], assignedDays: new Map(), seed: "s", kept: new Set() });
  assert.deepEqual(plan.map((item) => item.outcome), ["kept", "unfilled"], "A is the only one checked in and draws c1 again");
});
