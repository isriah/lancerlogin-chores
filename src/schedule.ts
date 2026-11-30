// When today's passes are due: the saved fixed times, or offsets from the day's first required meeting.
import type { Settings } from "./admin.ts";
import { localTime } from "./time.ts";

export type PassTimes = { readonly assign: string; readonly reassign: string };

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const pad = (value: number) => String(value).padStart(2, "0");
/** The job checks every 5 minutes, so 23:55 is the last time of day a pass can still run. */
export const latestPassMinute = 23 * 60 + 55;
/** HH:MM for a minute of the day, held inside the day (00:00 to 23:55): a pass is never moved to the day before or after. */
const toTime = (value: number) => { const clamped = Math.min(latestPassMinute, Math.max(0, value)); return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`; };

/**
 * Today's pass times. Fixed mode always has them. Meeting mode counts from the first required meeting's start, read as it is
 * now, so a meeting moved after the assignment pass moves only the replacement time; without a meeting nothing is due.
 */
export function passTimes(settings: Pick<Settings, "scheduleMode" | "assignTime" | "reassignTime" | "assignOffsetMinutes" | "reassignOffsetMinutes">, meetings: readonly { startsAt: string }[] | undefined, zone: string): PassTimes | undefined {
  if (settings.scheduleMode !== "meeting") return { assign: settings.assignTime, reassign: settings.reassignTime };
  const first = [...meetings ?? []].map((meeting) => Date.parse(meeting.startsAt)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  if (first === undefined) return undefined;
  const start = toMinutes(localTime(first, zone));
  return { assign: toTime(start + settings.assignOffsetMinutes), reassign: toTime(start + settings.reassignOffsetMinutes) };
}

export { toMinutes };
