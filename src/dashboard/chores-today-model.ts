// What Today's chores shows, as plain data and words, so it can be tested without a browser. The shapes are the Worker's
// GET /admin/chores/today reply (plans/CHORES-PR2-CONTRACT.md, "HTTP API").

export const todayPath = "/chores";
export const choresSettingsPath = "/settings/chores";
export const notionIntegrationsLabel = "Settings > Integrations > Notion";

export type PassName = "assign" | "reassign";
export type DiscordState = "none" | "pending" | "sent" | "uncertain" | "failed";
export type Pass = {
  readonly status: "pending" | "planned" | "delivering" | "done" | "skipped" | "failed";
  readonly trigger: "schedule" | "manual"; readonly ranAtMs: number; readonly skipReason: string | null;
  readonly replaced?: number; readonly unfilled?: number;
  readonly notion: { readonly written: number; readonly total: number; readonly failed: number; readonly uncertain: number };
  readonly discord: { readonly state: DiscordState; readonly sentAtMs: number | null };
};
export type AssignmentStatus = "assigned" | "replacement" | "reassigned" | "unfilled";
export type Assignment = {
  readonly id: string; readonly choreId: string; readonly choreName: string; readonly choreUrl: string | null; readonly slot: number;
  readonly memberId: string | null; readonly memberName: string | null;
  readonly status: AssignmentStatus;
  readonly checkedIn: boolean | null;
  readonly done: boolean; readonly noNotionAccount: boolean;
  readonly replaces: string | null;
  readonly canReassign: boolean;
  /** The kiosk gate today: when the member was first refused at check-out, and when a coach released them. */
  readonly gate: { readonly blockedMs: number | null; readonly releasedMs: number | null } | null;
  readonly canRelease: boolean;
};
export type PreviewPerson = { readonly name: string; readonly mention: boolean };
export type Preview = {
  readonly title: string;
  readonly lines: readonly { readonly choreName: string; readonly url: string | null; readonly people: readonly PreviewPerson[]; readonly unfilled: number }[];
  readonly sentAtMs: number | null;
  readonly reply: {
    readonly sentAtMs: number | null;
    readonly changes: readonly { readonly choreName: string; readonly replacement: PreviewPerson; readonly replaces: string }[];
    readonly unfilled: readonly { readonly choreName: string; readonly count: number }[];
  } | null;
};
export type TodayChore = { readonly id: string; readonly name: string; readonly area: string | null; readonly peopleNeeded: number; readonly url: string | null };
export type Today = {
  readonly date: string; readonly weekday: string;
  readonly enabled: boolean;
  readonly meeting: { readonly id: string; readonly title: string; readonly startsAt: string; readonly endsAt: string } | null;
  readonly nextMeeting: { readonly date: string; readonly label: string; readonly title: string; readonly startsAt: string } | null;
  readonly assignTime: string; readonly reassignTime: string; readonly timeZone: string;
  /** What the kiosk does at check-out today. */
  readonly gateMode: "off" | "warn" | "block";
  readonly assign: Pass | null; readonly reassign: Pass | null;
  readonly counts: { readonly slots: number; readonly filled: number; readonly unfilled: number; readonly expected: number; readonly checkedIn: number; readonly done: number; readonly doneOf: number };
  readonly chores: readonly TodayChore[];
  readonly assignments: readonly Assignment[];
  readonly unmatched: readonly { readonly memberId: string; readonly name: string }[];
  readonly crewLabel: string | null;
  readonly channel: { readonly id: string; readonly name: string | null } | null;
  readonly preview: Preview | null;
  readonly notionProblem: string | null;
  /** The Chore log's Status has no Missed option yet, so past chores left undone still say Assigned. */
  readonly missedOptionMissing?: boolean;
  readonly canRunAssign: boolean;
  readonly canRunReassign: boolean;
  /** The day's latest updated list, if one was asked for. */
  readonly listPost: { readonly state: "pending" | "sent" | "uncertain" | "failed" | "skipped"; readonly atMs: number } | null;
  /** What Post updated list would send now: mention is true only for holders whose chore no post of the day announced yet. */
  readonly listPreview: { readonly title: string; readonly lines: Preview["lines"] } | null;
  readonly canPostList: boolean;
  readonly canReshuffle: boolean;
  /** For Reshuffle chores: chores not Done (they move), chores Done (they stay) and checked-in members without a chore. */
  readonly reshuffle: { readonly notDone: number; readonly done: number; readonly free: number };
};
/** The reply to Reshuffle chores. */
export type Reshuffled = Today & { readonly reshuffled: { readonly changed: number; readonly unfilled: number; readonly kept: number } };
export type ReassignOption = { readonly memberId: string; readonly name: string; readonly days: number };
export type ReassignOptions = {
  readonly assignmentId: string; readonly choreName: string; readonly holder: string | null; readonly expectedMemberId: string | null;
  readonly suggested: ReassignOption | null; readonly options: readonly ReassignOption[];
};
export type Tone = "success" | "warning" | "error" | "neutral";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "15:00" as "3:00 PM". Anything that is not HH:MM is shown as given. */
export function clockText(value: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hours = Number(match[1]);
  return `${hours % 12 || 12}:${match[2]} ${hours < 12 ? "AM" : "PM"}`;
}

/** A moment in the installation's time zone, as "3:00 PM". */
/** The kiosk gate's pill on a row: released wins over blocked, since it is the later state. */
export function gatePill(row: Pick<Assignment, "gate">, timeZone: string): { label: string; tone: "success" | "warning" } | undefined {
  if (row.gate?.releasedMs) return { label: `Released at ${timeOfDay(row.gate.releasedMs, timeZone)}`, tone: "success" };
  if (row.gate?.blockedMs) return { label: `Blocked at check-out ${timeOfDay(row.gate.blockedMs, timeZone)}`, tone: "warning" };
  return undefined;
}

export function timeOfDay(ms: number, timeZone: string): string {
  try { return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(ms); }
  catch { return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(ms); }
}

/** A meeting time, given as HH:MM or as a timestamp, as "2:00 PM". */
export function meetingTime(value: string, timeZone: string): string {
  if (/^\d{1,2}:\d{2}$/.test(value)) return clockText(value);
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? value : timeOfDay(ms, timeZone);
}

/** "2:00 to 5:00 PM", or "11:00 AM to 1:00 PM" when the halves of the day differ. */
export function timeRange(startsAt: string, endsAt: string, timeZone: string): string {
  const start = meetingTime(startsAt, timeZone), end = meetingTime(endsAt, timeZone);
  const startHalf = / (AM|PM)$/.exec(start)?.[1], endHalf = / (AM|PM)$/.exec(end)?.[1];
  return `${startHalf && startHalf === endHalf ? start.slice(0, -3) : start} to ${end}`;
}

/** "2026-09-07" as "September 7, 2026", without moving the day across time zones. */
export function longDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

/** Only web links open from the page; anything else (javascript:, data:) is shown as text. */
export function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const parsed = new URL(url); return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null; }
  catch { return null; }
}

/** The Discord channel's name as people know it, or "the chosen channel" when Discord did not answer. */
export function channelText(channel: Today["channel"]): string {
  if (!channel) return "the chosen channel";
  return channel.name ? `#${channel.name.replace(/^#/, "")}` : "the chosen channel";
}

const ran = (pass: Pass | null) => Boolean(pass && (pass.status === "planned" || pass.status === "delivering" || pass.status === "done"));
export const assigned = (today: Today) => ran(today.assign);
export const replaced = (today: Today) => ran(today.reassign);

/** Which moment of the day the page is in. */
export type TodayStage = "off-day" | "before" | "assigned" | "after";
export function todayStage(today: Today): TodayStage {
  if (!today.meeting) return "off-day";
  if (replaced(today)) return "after";
  if (assigned(today) || today.assignments.length > 0) return "assigned";
  return "before";
}

/** The run card's pill. */
export function runPill(today: Today): { label: string; tone: Tone } {
  const tone: Tone = "success";
  if (today.assign?.status === "failed") return { label: "Assignment failed", tone: "error" };
  if (today.assign?.status === "skipped") return { label: "Skipped", tone: "neutral" };
  if (today.reassign?.status === "failed") return { label: "Replacement failed", tone: "error" };
  if (replaced(today)) return { label: `Assigned and reassigned`, tone };
  if (assigned(today)) return { label: `Assigned`, tone };
  if (!today.enabled) return { label: "Chores is off", tone: "neutral" };
  return { label: `Waiting for ${clockText(today.assignTime)}`, tone: "neutral" };
}

/** The three summary tiles. */
export function summaryTiles(today: Today): { label: string; value: string }[] {
  const { counts } = today;
  const done = assigned(today) && counts.doneOf > 0 ? `${counts.done} of ${counts.doneOf}` : "–";
  return [
    { label: "Slots filled", value: `${assigned(today) ? counts.filled : 0} of ${counts.slots}` },
    { label: "Checked in", value: `${counts.checkedIn} of ${counts.expected}` },
    { label: "Done in Notion", value: done },
  ];
}

function passProblem(pass: Pass, name: string): string | undefined {
  if (pass.status === "skipped") return `Skipped${pass.skipReason ? `: ${pass.skipReason}` : ""}`;
  if (pass.status === "failed") return `${name} failed${pass.skipReason ? `: ${pass.skipReason}` : ""}`;
  return undefined;
}

/** The Assignment line. */
export function assignmentLine(today: Today): string {
  const pass = today.assign;
  if (!pass || pass.status === "pending") return `Runs at ${clockText(today.assignTime)}`;
  const problem = passProblem(pass, "The assignment");
  if (problem) return problem;
  const by = pass.trigger === "manual" ? " (run by hand)" : "";
  return `Ran at ${timeOfDay(pass.ranAtMs, today.timeZone)}${by}`;
}

/** The Replacement line. */
export function replacementLine(today: Today): string {
  const pass = today.reassign;
  if (!pass || pass.status === "pending") return `Runs at ${clockText(today.reassignTime)}, once`;
  const problem = passProblem(pass, "The replacement");
  if (problem) return problem;
  const swapped = pass.replaced ?? 0, open = pass.unfilled ?? 0;
  const outcome = swapped === 0 && open === 0 ? "everyone assigned was checked in"
    : [swapped ? `${swapped} replaced` : "nobody replaced", open ? `${open} left unfilled` : ""].filter(Boolean).join(", ");
  return `Ran at ${timeOfDay(pass.ranAtMs, today.timeZone)}${pass.trigger === "manual" ? " (run by hand)" : ""}: ${outcome}`;
}

/** The Chore log line. */
export function choreLogLine(today: Today): string {
  const passes = [today.assign, today.reassign].filter((pass): pass is Pass => ran(pass));
  if (!passes.length) return "Nothing yet";
  const sum = (key: keyof Pass["notion"]) => passes.reduce((total, pass) => total + pass.notion[key], 0);
  const total = sum("total"), written = sum("written"), failed = sum("failed"), uncertain = sum("uncertain");
  // A run writes one row per filled slot and none for an unfilled one.
  if (total === 0) return "Nothing to write";
  if (written === total && !failed && !uncertain) return `${plural(written, "row")} written, all confirmed`;
  const parts = [`${written} of ${plural(total, "row")} written`];
  if (failed) parts.push(`${failed} failed`);
  if (uncertain) parts.push(`${uncertain} not confirmed by Notion`);
  const waiting = total - written - failed - uncertain;
  if (waiting > 0 && !failed && !uncertain) parts.push("still writing");
  return parts.join(", ");
}

export type DiscordLine = { readonly text: string; readonly retry: PassName | null; readonly preview: boolean };

/** The Discord line: what was posted where, whether to offer Retry, and whether there is a message to preview. */
export function discordLine(today: Today): DiscordLine {
  const where = channelText(today.channel);
  const preview = Boolean(today.preview);
  const pass = today.assign;
  if (!today.channel) return { text: "Not posting: no channel is chosen", retry: null, preview };
  if (!ran(pass)) return { text: `Posts to ${where} at ${clockText(today.assignTime)}`, retry: null, preview: false };
  const at = (ms: number | null) => ms ? ` at ${timeOfDay(ms, today.timeZone)}` : "";
  const parts: string[] = [];
  let retry: PassName | null = null;
  const post = pass!.discord;
  if (post.state === "sent") parts.push(`Posted to ${where}${at(post.sentAtMs)}`);
  else if (post.state === "pending") parts.push(`Posting to ${where}`);
  else if (post.state === "uncertain") { parts.push(`Discord did not confirm the post to ${where}`); retry = "assign"; }
  else if (post.state === "failed") { parts.push(`The post to ${where} failed`); retry = "assign"; }
  else parts.push(`Not posted to ${where}`);
  const reply = today.reassign && ran(today.reassign) ? today.reassign.discord : null;
  if (reply) {
    if (reply.state === "sent") parts.push(`changes replied${at(reply.sentAtMs)}`);
    else if (reply.state === "pending") parts.push("replying with the changes");
    else if (reply.state === "uncertain") { parts.push("Discord did not confirm the reply with the changes"); retry ??= "reassign"; }
    else if (reply.state === "failed") { parts.push("the reply with the changes failed"); retry ??= "reassign"; }
  }
  const list = today.listPost;
  if (list) {
    if (list.state === "sent") parts.push(`updated list posted${at(list.atMs)}`);
    else if (list.state === "pending") parts.push("posting the updated list");
    else if (list.state === "uncertain") parts.push("Discord did not confirm the updated list");
    else if (list.state === "failed") parts.push("the updated list failed");
  }
  return { text: parts.join("; "), retry, preview };
}

/** Next meeting, for a day with no required meeting. */
export function nextMeetingText(today: Today): string {
  const next = today.nextMeeting;
  if (!next) return "No required meeting in the next 14 days.";
  return `${next.title} at ${meetingTime(next.startsAt, today.timeZone)}. Chores will be picked at ${clockText(today.assignTime)}.`;
}

/** The warning about members assigned today who have no Notion account. Undefined when everyone has one. */
export function unmatchedText(today: Today): string | undefined {
  const names = today.unmatched.map((member) => member.name);
  if (!names.length) return undefined;
  return names.length === 1
    ? `1 member assigned today has no Notion account, so their Chore log row has no Person: ${names[0]}.`
    : `${names.length} members assigned today have no Notion account, so their Chore log rows have no Person: ${names.join(", ")}.`;
}

/** The catalogue summary: "9 chores, 15 people needed". */
export function catalogueSummary(chores: readonly TodayChore[]): string {
  const people = chores.reduce((total, chore) => total + chore.peopleNeeded, 0);
  return `${plural(chores.length, "chore")}, ${people} ${people === 1 ? "person" : "people"} needed`;
}

/** How many live holders are not checked in, for the Run replacement now confirmation. */
export function notCheckedIn(assignments: readonly Assignment[]): number {
  return assignments.filter((row) => (row.status === "assigned" || row.status === "replacement") && row.checkedIn === false).length;
}

export type AssignmentGroup = { readonly choreId: string; readonly choreName: string; readonly choreUrl: string | null; readonly rows: readonly Assignment[] };

/** Rows grouped by chore, in the order the Worker sent them (chore order, then slot). */
export function groupAssignments(assignments: readonly Assignment[]): AssignmentGroup[] {
  const groups: { choreId: string; choreName: string; choreUrl: string | null; rows: Assignment[] }[] = [];
  const byChore = new Map<string, (typeof groups)[number]>();
  for (const row of assignments) {
    let group = byChore.get(row.choreId);
    if (!group) { group = { choreId: row.choreId, choreName: row.choreName, choreUrl: row.choreUrl, rows: [] }; byChore.set(row.choreId, group); groups.push(group); }
    group.rows.push(row);
  }
  return groups;
}

export const statusPills: Readonly<Record<AssignmentStatus, { label: string; tone: Tone }>> = {
  assigned: { label: "Assigned", tone: "success" },
  replacement: { label: "Replacement", tone: "success" },
  reassigned: { label: "Reassigned", tone: "neutral" },
  unfilled: { label: "Unfilled", tone: "error" },
};

/** The Person cell of one row: the name, whether it is struck through, and the line under it. */
export function personCell(row: Assignment, today: Today): { name: string; struck: boolean; muted: boolean; sub: string | null } {
  if (row.status === "unfilled") return { name: row.replaces ? `No one left to replace ${row.replaces}` : "No one available", struck: false, muted: true, sub: null };
  const name = row.memberName ?? "Unknown member";
  if (row.status === "replacement") return { name, struck: false, muted: false, sub: row.replaces ? `Replaces ${row.replaces} today` : null };
  if (row.status === "reassigned") {
    const pass = today.reassign && ran(today.reassign) ? today.reassign : null;
    const sub = row.checkedIn ? "Reassigned today" : pass ? `Not checked in at ${timeOfDay(pass.ranAtMs, today.timeZone)}` : "Not checked in";
    return { name, struck: true, muted: false, sub };
  }
  return { name, struck: false, muted: false, sub: null };
}

export const checkedInText = (row: Assignment) => row.checkedIn === null ? "–" : row.checkedIn ? "Yes" : "No";

/** The row's action button and its accessible name, or undefined when the row has none. */
export function rowAction(row: Assignment): { label: string; ariaLabel: string } | undefined {
  if (!row.canReassign) return undefined;
  if (row.status === "unfilled") return { label: "Fill", ariaLabel: `Fill ${row.choreName}` };
  return { label: "Reassign", ariaLabel: `Reassign ${row.choreName} from ${row.memberName ?? "this member"}` };
}

/** The Assignments card's subheading. */
export function crewText(today: Today): string | undefined {
  const replacements = today.assignments.some((row) => row.status === "replacement");
  if (!today.crewLabel) return replacements ? "Replacements are for today only." : undefined;
  return replacements ? `${today.crewLabel}. Replacements are for today only.` : today.crewLabel;
}

/** One reassign option's words in the person select. */
export function optionLabel(option: ReassignOption, suggested: ReassignOption | null): string {
  return `${option.name}${suggested && option.memberId === suggested.memberId ? " (suggested)" : ""} · ${plural(option.days, "day")}`;
}

// Discord preview: each line is a list of segments the dialog renders. Text is always rendered as text (React escapes it),
// and a link is kept only when it is a web link.
export type Segment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly url: string }
  | { readonly kind: "mention"; readonly text: string };
export type PreviewBlock = { readonly heading: string; readonly lines: readonly (readonly Segment[])[] };

function people(list: readonly PreviewPerson[]): Segment[] {
  const out: Segment[] = [];
  list.forEach((person, index) => {
    if (index > 0) out.push({ kind: "text", text: person.mention && list[index - 1]!.mention ? " " : ", " });
    out.push(person.mention ? { kind: "mention", text: `@${person.name}` } : { kind: "text", text: person.name });
  });
  return out;
}

function choreSegment(name: string, url: string | null): Segment {
  const safe = safeUrl(url);
  return safe ? { kind: "link", text: name, url: safe } : { kind: "text", text: name };
}

/** The message and its reply as blocks of lines. */
export function previewBlocks(preview: Preview, timeZone: string): PreviewBlock[] {
  const blocks: PreviewBlock[] = [{
    heading: preview.title,
    lines: preview.lines.map((line) => {
      const segments: Segment[] = [{ kind: "text", text: "• " }, choreSegment(line.choreName, line.url), { kind: "text", text: " – " }, ...people(line.people)];
      if (line.unfilled > 0) segments.push({ kind: "text", text: `${line.people.length ? ", " : ""}${line.unfilled} unfilled` });
      return segments;
    }),
  }];
  const reply = preview.reply;
  if (reply) {
    const lines: Segment[][] = reply.changes.map((change) => [
      { kind: "text", text: `• ${change.choreName}: ` }, ...people([change.replacement]), { kind: "text", text: ` replaces ${change.replaces}` },
    ]);
    if (reply.unfilled.length) lines.push([{ kind: "text", text: `Unfilled: ${reply.unfilled.map((item) => `${item.choreName} (${item.count})`).join(", ")}` }]);
    const heading = reply.sentAtMs ? `Reply at ${timeOfDay(reply.sentAtMs, timeZone)}` : "Reply";
    blocks.push({ heading, lines });
  }
  return blocks;
}

/** Post updated list: the message it would send, as one block. */
export function listBlock(today: Today): PreviewBlock | undefined {
  const list = today.listPreview;
  return list ? previewBlocks({ title: list.title, lines: list.lines, sentAtMs: null, reply: null }, today.timeZone)[0] : undefined;
}

/** Post updated list: where it goes and who it pings. */
export function listIntro(today: Today): { where: string; pings: string } {
  const names = (today.listPreview?.lines ?? []).flatMap((line) => line.people.filter((person) => person.mention).map((person) => person.name));
  return {
    where: `Replies to today's post in ${channelText(today.channel)} with today's chores as they stand now.`,
    pings: names.length ? `Pings only members whose chore hasn't been posted yet: ${names.join(", ")}.` : "Pings no one: every chore listed was already posted today, or its holder has no Discord account linked.",
  };
}

/** Reshuffle chores: what moves, who is picked first, and what happens in Notion and Discord. */
export function reshuffleText(today: Today): { picks: string; effects: string } {
  const { notDone, done, free } = today.reshuffle;
  const kept = done ? ` ${plural(done, "chore")} already Done ${done === 1 ? "keeps its" : "keep their"} holder.` : "";
  return {
    picks: `Gives the ${plural(notDone, "chore")} not yet Done to members checked in now, picking the ${plural(free, "checked-in member")} without a chore first.${kept}`,
    effects: today.channel
      ? `Old Chore log rows go to Notion's trash and new ones are written. Discord gets the updated list as a reply to today's post, pinging everyone whose chore changed. Today only: a week crew isn't changed.`
      : "Old Chore log rows go to Notion's trash and new ones are written. Nothing is posted: no Discord channel is chosen. Today only: a week crew isn't changed.",
  };
}

/** The notice after a reshuffle. */
export function reshuffledText(result: Reshuffled["reshuffled"]): string {
  if (!result.changed) return "Nothing changed: everyone drew the chore they already had.";
  const unfilled = result.unfilled ? ` ${plural(result.unfilled, "chore")} ${result.unfilled === 1 ? "is" : "are"} unfilled: not enough members are checked in.` : "";
  return `Reshuffled ${plural(result.changed, "chore")}.${unfilled}`;
}

/** The line above the message: where it went, or would go. */
export function previewStatus(today: Today): string {
  const where = channelText(today.channel);
  const sent = today.preview?.sentAtMs;
  if (sent) return `Posted to ${where} at ${timeOfDay(sent, today.timeZone)}.`;
  if (!today.channel) return "Not posted: no Discord channel is chosen.";
  return `Not posted to ${where} yet.`;
}
