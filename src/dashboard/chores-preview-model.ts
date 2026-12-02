// The words of the Preview chores dialog on Settings > Chores, without a browser.
import { clockText } from "./chores-today-model.ts";
import { zoneClock } from "./chores-settings-model.ts";

export type PreviewSlot = { readonly memberId: string | null; readonly name: string | null; readonly teams: readonly string[] };
export type PreviewChore = { readonly choreId: string; readonly name: string; readonly area: string | null; readonly url: string | null; readonly peopleNeeded: number; readonly slots: readonly PreviewSlot[] };
export type Preview = {
  readonly meeting: { readonly date: string; readonly title: string; readonly startsAt: string } | null;
  readonly empty: "no_meeting" | "catalog_unread" | "catalog_error" | "no_chores" | null;
  readonly timeZone: string;
  readonly pairTeams: boolean;
  readonly expected: number;
  readonly chores: readonly PreviewChore[];
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const shortDay = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));

/** The line under the title: which meeting, how many members, and that nothing is saved. */
export function previewIntro(preview: Preview): string {
  const meeting = preview.meeting!;
  const start = Date.parse(meeting.startsAt);
  const at = Number.isFinite(start) ? ` at ${clockText(zoneClock(start, preview.timeZone))}` : "";
  return `If chores ran now for ${meeting.title}, ${shortDay(meeting.date)}${at}, with all ${plural(preview.expected, "expected member")} checked in. Nothing is saved, written to Notion or posted to Discord.`;
}

/** The dialog's text when there is nothing to pick. */
export function emptyText(preview: Preview): string {
  if (preview.empty === "no_meeting") return "No required meeting in the next 7 days, so there's nothing to preview.";
  if (preview.empty === "catalog_error") return "Chores couldn't read the Chores database from Notion just now. It tries again every 15 minutes; if this stays, check the Notion connection in Settings > Integrations > Notion.";
  if (preview.empty === "catalog_unread") return "Chores hasn't read the Chores database from Notion yet. It does within a few minutes of setup; try again shortly.";
  return `No active chore in the Chores database runs on ${shortDay(preview.meeting!.date)}, so there's nothing to preview.`;
}

export function previewTiles(preview: Preview): { label: string; value: string }[] {
  const slots = preview.chores.flatMap((chore) => chore.slots);
  const filled = slots.filter((slot) => slot.memberId).length;
  const picked = new Set(slots.flatMap((slot) => slot.memberId ? [slot.memberId] : [])).size;
  return [
    { label: "Places filled", value: `${filled} of ${slots.length}` },
    { label: "Members picked", value: `${picked} of ${preview.expected}` },
    { label: "No chore", value: String(Math.max(0, preview.expected - picked)) },
  ];
}

/** "Shop · 2 people" under a chore's name. */
export function choreSub(chore: PreviewChore): string {
  return [chore.area, `${chore.peopleNeeded} ${chore.peopleNeeded === 1 ? "person" : "people"}`].filter(Boolean).join(" · ");
}

/** "1 of 2 filled" when a chore is short of people, else undefined. */
export function shortText(chore: PreviewChore): string | undefined {
  const filled = chore.slots.filter((slot) => slot.memberId).length;
  return filled < chore.slots.length ? `${filled} of ${chore.slots.length} filled` : undefined;
}

/** Team tags show only where pairing applies: pairing on, and a chore that needs two or more people. */
export const showTeams = (preview: Preview, chore: PreviewChore) => preview.pairTeams && chore.slots.length > 1;

/** Whether any team tag shows, so the note about them appears only when there is one to explain. */
export const hasTeamTags = (preview: Preview) => preview.chores.some((chore) => showTeams(preview, chore) && chore.slots.some((slot) => slot.teams.length));
