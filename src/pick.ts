// The picking engine: who holds which chore slot today. Pure functions over plain data, no database, no network and no
// clock, so the same inputs always give the same outputs. The job and the routes load the inputs and persist the outputs.
//
// - Nobody gets two chores on one day. Slots nobody can fill are `unfilled`.
// - Order: fewest assigned days first, ties by the run's seeded order (`pickingOrder` in ledger.ts).
// - Team mix: a chore that already has someone on it prefers the first candidate in order who shares no team with them.
//   A member with no team label counts as the "no team" group, so two unlabelled members are the same team.
// - Week mode reuses the saved crew; a crew holder who cannot serve today leaves the slot to someone for today only.
// - Replacement (the 3:30 pass) is freeze-based: holders not checked in are replaced from those who are.
import { pickingOrder } from "./ledger.ts";

export type Slot = { choreId: string; choreName: string; slot: number };
export type Candidate = { memberId: string; name: string; teamLabelIds: readonly string[] };
export type CrewHolder = { choreId: string; slot: number; memberId: string | null; memberName: string };
export type PlannedSlot = { choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: "assigned" | "unfilled" };

export type LiveHolding = { assignmentId: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: "assigned" | "replacement" | "unfilled" };
export type ReplacementPlan = { assignmentId: string; outcome: "kept" | "replaced" | "unfilled"; replacement: { memberId: string; name: string } | null };

/** A deterministic tie-break from the run's seed: same seed and member, same number. FNV-1a (32-bit) of seed and member. */
export function seededTieBreak(seed: string): (memberId: string) => number {
  return (memberId: string) => {
    const text = `${seed}\u0000${memberId}`;
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return hash >>> 0;
  };
}

const NO_TEAM = "\u0000no-team";
const teamsOf = (candidate: Candidate): string[] => (candidate.teamLabelIds.length ? [...candidate.teamLabelIds] : [NO_TEAM]);

/** Eligible candidates by member ID, keeping the first entry when a member is listed twice. */
function byMember(eligible: readonly Candidate[]): Map<string, Candidate> {
  const map = new Map<string, Candidate>();
  for (const candidate of eligible) if (!map.has(candidate.memberId)) map.set(candidate.memberId, candidate);
  return map;
}

/**
 * The next member to take a slot: the first in `order` not yet used, preferring one who shares no team with `onChore`
 * when the chore already has someone on it. `null` when nobody is left.
 */
function choose(order: readonly string[], used: ReadonlySet<string>, candidates: ReadonlyMap<string, Candidate>, onChore: readonly string[]): Candidate | null {
  const free = order.filter((memberId) => !used.has(memberId));
  if (!free.length) return null;
  const taken = new Set(onChore.flatMap((memberId) => {
    const candidate = candidates.get(memberId);
    return candidate ? teamsOf(candidate) : [];
  }));
  const mixed = onChore.length ? free.find((memberId) => teamsOf(candidates.get(memberId)!).every((team) => !taken.has(team))) : undefined;
  return candidates.get(mixed ?? free[0]!)!;
}

const slotKey = (choreId: string, slot: number) => `${choreId}\u0000${slot}`;

/** The assignment pass. `eligible`: expected at today's required meeting, active, no excluded label. */
export function planAssignment(input: {
  slots: readonly Slot[]; eligible: readonly Candidate[]; assignedDays: ReadonlyMap<string, number>;
  crew: readonly CrewHolder[];
  seed: string;
}): { slots: PlannedSlot[]; newCrew: CrewHolder[] } {
  const candidates = byMember(input.eligible);
  const order = pickingOrder([...candidates.keys()], input.assignedDays, seededTieBreak(input.seed));
  const crew = new Map<string, CrewHolder>();
  for (const row of input.crew) if (!crew.has(slotKey(row.choreId, row.slot))) crew.set(slotKey(row.choreId, row.slot), row);

  const used = new Set<string>();
  const onChore = new Map<string, string[]>();
  const holder = new Map<number, Candidate>();
  const put = (index: number, candidate: Candidate) => {
    holder.set(index, candidate);
    used.add(candidate.memberId);
    const people = onChore.get(input.slots[index]!.choreId) ?? [];
    people.push(candidate.memberId);
    onChore.set(input.slots[index]!.choreId, people);
  };

  // Keep every saved crew holder who can serve today first, so nobody else takes them for another slot.
  input.slots.forEach((slot, index) => {
    const row = crew.get(slotKey(slot.choreId, slot.slot));
    const candidate = row?.memberId == null ? undefined : candidates.get(row.memberId);
    if (candidate && !used.has(candidate.memberId)) put(index, candidate);
  });

  // Fill the rest in chore order. A slot with no crew row gets a week-long holder; one whose holder cannot serve today
  // gets someone for today only.
  const newCrew: CrewHolder[] = [];
  input.slots.forEach((slot, index) => {
    if (holder.has(index)) return;
    const candidate = choose(order, used, candidates, onChore.get(slot.choreId) ?? []);
    if (!candidate) return;
    put(index, candidate);
    if (!crew.has(slotKey(slot.choreId, slot.slot))) newCrew.push({ choreId: slot.choreId, slot: slot.slot, memberId: candidate.memberId, memberName: candidate.name });
  });

  return {
    slots: input.slots.map((slot, index) => {
      const candidate = holder.get(index);
      return candidate
        ? { choreId: slot.choreId, choreName: slot.choreName, slot: slot.slot, memberId: candidate.memberId, memberName: candidate.name, status: "assigned" }
        : { choreId: slot.choreId, choreName: slot.choreName, slot: slot.slot, memberId: null, memberName: null, status: "unfilled" };
    }),
    newCrew,
  };
}

const isLive = (holding: LiveHolding): holding is LiveHolding & { memberId: string } =>
  holding.memberId !== null && (holding.status === "assigned" || holding.status === "replacement");

type ReplacementInput = {
  holdings: readonly LiveHolding[]; present: ReadonlySet<string>; eligible: readonly Candidate[];
  assignedDays: ReadonlyMap<string, number>; seed: string;
};

/** Present, eligible members in picking order, and the members who already hold a live chore today. */
function replacementPool(input: ReplacementInput) {
  const candidates = byMember(input.eligible.filter((candidate) => input.present.has(candidate.memberId)));
  const order = pickingOrder([...candidates.keys()], input.assignedDays, seededTieBreak(input.seed));
  const used = new Set(input.holdings.filter(isLive).map((holding) => holding.memberId));
  return { candidates, order, used };
}

/** The replacement pass. `present`: member IDs checked in now (frozen). Holders not present are replaced. */
export function planReplacement(input: ReplacementInput): ReplacementPlan[] {
  const { candidates, order, used } = replacementPool(input);
  // Who stays on each chore: present live holders now, then each replacement as it is made. Absent holders are leaving.
  const onChore = new Map<string, string[]>();
  for (const holding of input.holdings) {
    if (!isLive(holding) || !input.present.has(holding.memberId)) continue;
    onChore.set(holding.choreId, [...(onChore.get(holding.choreId) ?? []), holding.memberId]);
  }
  // Team checks need every current holder's teams, including present holders who are no longer eligible.
  const teamsKnown = new Map(candidates);
  for (const candidate of input.eligible) if (!teamsKnown.has(candidate.memberId)) teamsKnown.set(candidate.memberId, candidate);

  return input.holdings.map((holding): ReplacementPlan => {
    if (holding.status === "unfilled" || holding.memberId === null) return { assignmentId: holding.assignmentId, outcome: "unfilled", replacement: null };
    if (input.present.has(holding.memberId)) return { assignmentId: holding.assignmentId, outcome: "kept", replacement: null };
    const people = onChore.get(holding.choreId) ?? [];
    const pick = choose(order, used, teamsKnown, people);
    if (!pick) return { assignmentId: holding.assignmentId, outcome: "unfilled", replacement: null };
    used.add(pick.memberId);
    onChore.set(holding.choreId, [...people, pick.memberId]);
    return { assignmentId: holding.assignmentId, outcome: "replaced", replacement: { memberId: pick.memberId, name: pick.name } };
  });
}

/**
 * Reshuffle chores: every slot not `kept` (Done) gets a new holder from members checked in now. Members without a chore
 * today come first, then the holders being reshuffled, each group fewest assigned days first with seeded ties; pairing
 * across teams applies as in the other passes. A slot nobody is left for is unfilled. `kept` holders keep their chore and
 * are not picked again. An outcome "kept" here means the same member drew the same slot, so nothing changes.
 */
export function planReshuffle(input: ReplacementInput & { kept: ReadonlySet<string> }): ReplacementPlan[] {
  const candidates = byMember(input.eligible.filter((candidate) => input.present.has(candidate.memberId)));
  const ranked = pickingOrder([...candidates.keys()], input.assignedDays, seededTieBreak(input.seed));
  const moving = new Set(input.holdings.filter((holding) => isLive(holding) && !input.kept.has(holding.assignmentId)).map((holding) => holding.memberId!));
  const order = [...ranked.filter((memberId) => !moving.has(memberId)), ...ranked.filter((memberId) => moving.has(memberId))];
  const used = new Set<string>();
  const onChore = new Map<string, string[]>();
  for (const holding of input.holdings) {
    if (!isLive(holding) || !input.kept.has(holding.assignmentId)) continue;
    used.add(holding.memberId);
    onChore.set(holding.choreId, [...(onChore.get(holding.choreId) ?? []), holding.memberId]);
  }
  const teamsKnown = new Map(candidates);
  for (const candidate of input.eligible) if (!teamsKnown.has(candidate.memberId)) teamsKnown.set(candidate.memberId, candidate);
  return input.holdings.map((holding): ReplacementPlan => {
    if (input.kept.has(holding.assignmentId)) return { assignmentId: holding.assignmentId, outcome: "kept", replacement: null };
    const people = onChore.get(holding.choreId) ?? [];
    const pick = choose(order, used, teamsKnown, people);
    if (!pick) return { assignmentId: holding.assignmentId, outcome: "unfilled", replacement: null };
    used.add(pick.memberId);
    onChore.set(holding.choreId, [...people, pick.memberId]);
    if (pick.memberId === holding.memberId) return { assignmentId: holding.assignmentId, outcome: "kept", replacement: null };
    return { assignmentId: holding.assignmentId, outcome: "replaced", replacement: { memberId: pick.memberId, name: pick.name } };
  });
}

/** Options for one slot: present, eligible, no live chore today, fewest days first, seeded ties. First is the suggestion. */
export function replacementOptions(input: ReplacementInput): { memberId: string; name: string; days: number }[] {
  const { candidates, order, used } = replacementPool(input);
  return order.filter((memberId) => !used.has(memberId)).map((memberId) => ({
    memberId, name: candidates.get(memberId)!.name, days: input.assignedDays.get(memberId) ?? 0,
  }));
}
