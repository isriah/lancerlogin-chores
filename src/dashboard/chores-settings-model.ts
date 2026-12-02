// What the Schedule, Who gets chores and Discord cards show, as plain data and words, so it can be tested without a browser.
// The shapes are the Worker's settings routes (plans/CHORES-PR2-CONTRACT.md, "HTTP API").
import { clockText, longDate } from "./chores-today-model.ts";

export const configurationPath = "/settings/configuration";
export const configurationLabel = "Settings > Attendance > Configuration";
export const labelsPath = "/settings/labels";
export const labelsLabel = "Settings > Attendance > Labels";
export const discordPath = "/settings/integrations";
export const discordLabel = "Settings > Integrations > Discord";

export type Settings = {
  readonly enabled: boolean; readonly revision: number;
  readonly assignTime: string; readonly reassignTime: string;
  readonly period: "week" | "day";
  /** "meeting": the passes run at offsets (signed minutes; -30 is 30 minutes before) from the first required meeting's start. */
  readonly scheduleMode: "fixed" | "meeting"; readonly assignOffsetMinutes: number; readonly reassignOffsetMinutes: number;
  /** The kiosk: show members their chore at check-in, and what happens at check-out before the chore is Done. */
  readonly kioskNotice: boolean; readonly gateMode: "off" | "warn" | "block";
  readonly discordChannelId: string | null;
  readonly excludedLabelIds: readonly string[]; readonly teamLabelIds: readonly string[]; readonly pairTeams: boolean;
  readonly reportingStartDate: string | null;
  readonly timeZone: string;
  readonly nextMeeting: { readonly date: string; readonly label: string; readonly title: string; readonly startsAt: string } | null;
  readonly weekMeetings: readonly { readonly date: string; readonly title: string; readonly startsAt: string }[] | null;
  readonly catalog: Catalog;
};
export type SettingsField = Exclude<keyof Settings, "revision" | "reportingStartDate" | "timeZone" | "nextMeeting" | "weekMeetings" | "catalog">;
/** The last read of the Chores database from Notion. */
export type Catalog = { readonly readMs: number | null; readonly failed: boolean; readonly activeChores: number };
export type RefreshReply = { readonly result: "read" | "unfinished" | "failed"; readonly catalog: Catalog };

const agoText = (ms: number, now: number) => {
  const minutes = Math.max(0, Math.round((now - ms) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
};

/** The line under the Chores card's buttons: "Chores database read 2 hours ago · 9 active chores." */
export function catalogText(catalog: Catalog, now: number): string {
  if (!catalog.readMs) return "The Chores database hasn't been read from Notion yet.";
  if (catalog.failed) return `Chores couldn't read the Chores database from Notion ${agoText(catalog.readMs, now)}. It tries again every 15 minutes.`;
  return `Chores database read ${agoText(catalog.readMs, now)} · ${catalog.activeChores} active chore${catalog.activeChores === 1 ? "" : "s"}. Only chores with Active ticked are used.`;
}

/** The notice after Refresh from Notion. */
export function refreshText(reply: RefreshReply): { tone: "success" | "warning" | "error"; text: string } {
  if (reply.result === "failed") return { tone: "error", text: "Notion didn't answer, so the chore list wasn't refreshed. Try again in a minute." };
  if (reply.result === "unfinished") return { tone: "warning", text: "Part of the Chores database was read. Chores reads the rest within a few minutes." };
  return { tone: "success", text: `Chore list refreshed: ${reply.catalog.activeChores} active chore${reply.catalog.activeChores === 1 ? "" : "s"}.` };
}
export type Label = { readonly id: string; readonly name: string; readonly active: boolean };
export type Channel = { readonly id: string; readonly name: string; readonly category: string | null };
export type ChannelsReply = { readonly connected: true; readonly channels: readonly Channel[] } | { readonly connected: false };

/** The fields each card saves, so a card never sends another card's unsaved edits. */
export const cardFields = {
  chores: ["enabled"],
  schedule: ["scheduleMode", "assignTime", "reassignTime", "assignOffsetMinutes", "reassignOffsetMinutes", "period"],
  who: ["excludedLabelIds", "teamLabelIds", "pairTeams"],
  discord: ["discordChannelId"],
  kiosk: ["kioskNotice", "gateMode"],
} as const satisfies Record<string, readonly SettingsField[]>;
export type CardId = keyof typeof cardFields;

/** The PUT body for one card: the shared revision and only that card's fields. */
export function cardBody(card: CardId, revision: number, draft: Partial<Record<SettingsField, unknown>>): Record<string, unknown> {
  const body: Record<string, unknown> = { revision };
  for (const field of cardFields[card]) body[field] = draft[field];
  return body;
}

/** A key that changes only when one card's saved values change, so a save in another card keeps this card's edits. */
export function savedKey(card: CardId, settings: Settings): string {
  return JSON.stringify(cardFields[card].map((field) => settings[field]));
}

/** The schedule's problem, or undefined. The replacement must come after the assignment on the same day. */
export function scheduleProblem(assignTime: string, reassignTime: string): { field: "assignTime" | "reassignTime"; text: string } | undefined {
  const valid = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!valid.test(assignTime)) return { field: "assignTime", text: "Enter the time to assign chores." };
  if (!valid.test(reassignTime)) return { field: "reassignTime", text: "Enter the time to replace absent members." };
  if (reassignTime <= assignTime) return { field: "reassignTime", text: `The replacement time must be later than the assignment time, ${clockText(assignTime)}.` };
  return undefined;
}

export const offsetLimit = 720;

/** A signed offset as the card shows it: minutes, and before or after the start. */
export function splitOffset(offset: number): { minutes: number; after: boolean } {
  return { minutes: Math.abs(offset), after: offset >= 0 };
}
export const joinOffset = (minutes: number, after: boolean) => after ? minutes : -minutes;

/** The meeting-relative schedule's problem, or undefined: whole minutes up to 12 hours, and the replacement after the assignment. */
export function offsetProblem(assign: { minutes: number; after: boolean }, reassign: { minutes: number; after: boolean }): { field: "assignOffsetMinutes" | "reassignOffsetMinutes"; text: string } | undefined {
  const valid = (value: number) => Number.isInteger(value) && value >= 0 && value <= offsetLimit;
  if (!valid(assign.minutes)) return { field: "assignOffsetMinutes", text: "Enter whole minutes, up to 720 (12 hours), for assigning chores." };
  if (!valid(reassign.minutes)) return { field: "reassignOffsetMinutes", text: "Enter whole minutes, up to 720 (12 hours), for replacing absent members." };
  if (joinOffset(reassign.minutes, reassign.after) <= joinOffset(assign.minutes, assign.after)) return { field: "reassignOffsetMinutes", text: "Absent members must be replaced later than chores are assigned." };
  return undefined;
}

/** The words in the Schedule card's tooltips. */
export function scheduleTip(timeZone: string): string {
  return `Chores run only on days with a required meeting, in the installation's time zone (${timeZoneName(timeZone)}). Chores checks every 5 minutes, so a pass can start up to 5 minutes after its time. Relative times count from the first required meeting of the day; if a meeting moves after chores are assigned, the assignments stay and the replacement time follows the meeting.`;
}
/** HH:MM of an instant in the installation's time zone. */
export function zoneClock(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

/** The example for the next meeting with the offsets being edited, held inside the day as the job holds them. */
export function meetingExample(next: Settings["nextMeeting"], assignOffset: number, reassignOffset: number, timeZone: string): string | undefined {
  if (!next) return undefined;
  const start = Date.parse(next.startsAt);
  if (!Number.isFinite(start)) return undefined;
  const clock = zoneClock(start, timeZone);
  const base = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
  const at = (offset: number) => { const value = Math.min(23 * 60 + 55, Math.max(0, base + offset)); return clockText(`${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`); };
  return `Next meeting: ${next.title}, ${next.label} at ${clockText(clock)}. Chores are assigned at ${at(assignOffset)} and absent members replaced at ${at(reassignOffset)}.`;
}

/** The Schedule card's preview of the meetings left this week that chores run for, each day's first required meeting. */
export function weekText(week: Settings["weekMeetings"], enabled: boolean, timeZone: string): string {
  if (!week) return "Attendance is unavailable, so this week's meetings can't be shown.";
  const off = enabled ? "" : " Chores is off, so none of them get chores until it's switched on.";
  if (!week.length) return "No required meetings are left this week, so no chores run until next week.";
  const day = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
  const items = week.map((meeting) => { const start = Date.parse(meeting.startsAt); return `${day(meeting.date)} (${meeting.title}${Number.isFinite(start) ? `, ${clockText(zoneClock(start, timeZone))}` : ""})`; });
  const list = items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  return `This week, chores run for ${list}.${off}`;
}

export const kioskTip = "Before the kiosk reminds or stops someone, Chores checks their row in Notion, so a chore ticked Done a moment ago counts. Done is also copied from Notion every 5 minutes. When the copy is older than 15 minutes, or a kiosk is offline or replaying queued scans, or runs an older version, members check out as usual. Nothing shows at the kiosk while Chores is off or in dry-run.";
export const noticeTip = "When a member who has a chore today checks in, the kiosk's welcome screen also shows the chore and its area.";
export const warnTip = "The member checks out as usual, and the kiosk reminds them that their chore isn't marked Done.";
export const blockTip = "The kiosk doesn't check the member out until their chore is marked Done. A coach can release them on Today's chores. A member who leaves anyway can contest the missed check-out.";

export const replaceTip = "Anyone assigned who is not checked in by then is replaced, for today only.";
export const neverTip = "Members with any of these labels are never picked for a chore, for example mentors, coaches and parent volunteers.";
export const pairTip = "For a chore that needs two or more people, Chores tries to pair members with different team labels, for example one from Mechanical and one from Programming. A member with no team label can still be picked.";
export const listsTip = "A label can be in one list only, so each Add list leaves out the labels already chosen in the other.";

/** The time zone in words, such as "Pacific Time", falling back to its IANA name. */
export function timeZoneName(timeZone: string): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" }).formatToParts(0).find((item) => item.type === "timeZoneName");
    return part?.value ?? timeZone;
  } catch { return timeZone; }
}

/** What fair picking counts from. `null` means Attendance has no reporting start date, so all history counts. */
export function reportingStartText(date: string | null): string {
  return date
    ? `Fair picking counts each member's chores since Attendance's reporting start date, ${longDate(date)}.`
    : "Fair picking counts each member's chores over all history, because Attendance has no reporting start date.";
}

export type ChipList = "excludedLabelIds" | "teamLabelIds";
export type Chip = { readonly id: string; readonly name: string; readonly missing: boolean; readonly archived: boolean };

/** A list's chosen labels as chips, by name; a label that no longer exists is kept as a note the Admin can remove. */
export function chips(ids: readonly string[], labels: readonly Label[]): Chip[] {
  const byId = new Map(labels.map((label) => [label.id, label]));
  return ids.map((id) => {
    const label = byId.get(id);
    return label ? { id, name: label.name, missing: false, archived: !label.active } : { id, name: "Deleted label", missing: true, archived: false };
  }).sort((a, b) => Number(a.missing) - Number(b.missing) || a.name.localeCompare(b.name));
}

/** Labels either list may still add: active, and in neither list (a label is in one list only). */
export function availableLabels(labels: readonly Label[], excluded: readonly string[], team: readonly string[]): Label[] {
  const taken = new Set([...excluded, ...team]);
  return labels.filter((label) => label.active && !taken.has(label.id)).sort((a, b) => a.name.localeCompare(b.name));
}

/** The first option of an Add select. */
export function addPrompt(available: number): string {
  return available ? `Add a label (${available} available)…` : "Every label is already chosen";
}

/** Add a label to one list, taking it out of the other. */
export function addLabel(lists: { excludedLabelIds: readonly string[]; teamLabelIds: readonly string[] }, list: ChipList, id: string) {
  const other: ChipList = list === "excludedLabelIds" ? "teamLabelIds" : "excludedLabelIds";
  return { ...lists, [list]: lists[list].includes(id) ? [...lists[list]] : [...lists[list], id], [other]: lists[other].filter((item) => item !== id) } as { excludedLabelIds: string[]; teamLabelIds: string[] };
}

export function removeLabel(lists: { excludedLabelIds: readonly string[]; teamLabelIds: readonly string[] }, list: ChipList, id: string) {
  return { ...lists, [list]: lists[list].filter((item) => item !== id) } as { excludedLabelIds: string[]; teamLabelIds: string[] };
}

export const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");

export type ChannelGroup = { readonly category: string | null; readonly channels: readonly { readonly id: string; readonly label: string }[] };

/** Channels grouped under their categories, in Discord's order. Channels with no category come first, ungrouped. */
export function channelGroups(channels: readonly Channel[]): ChannelGroup[] {
  const groups: { category: string | null; channels: { id: string; label: string }[] }[] = [];
  for (const channel of channels) {
    let group = groups.find((item) => item.category === channel.category);
    if (!group) { group = { category: channel.category, channels: [] }; groups.push(group); }
    group.channels.push({ id: channel.id, label: `#${channel.name.replace(/^#/, "")}` });
  }
  return groups.sort((a, b) => Number(a.category !== null) - Number(b.category !== null));
}

/** The words for the saved channel when it is not in the list just read. */
export function savedChannelLabel(id: string, channels: readonly Channel[] | undefined): string {
  const found = channels?.find((channel) => channel.id === id);
  if (found) return `#${found.name.replace(/^#/, "")}`;
  return channels ? "The saved channel (no longer visible to the bot)" : "The saved channel";
}
