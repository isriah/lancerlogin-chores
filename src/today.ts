// /admin/chores/today: Today's chores for Admins and Operators, and its actions. Running a pass here plans it at once (local
// work only); the job then writes the Chore log and posts to Discord. Every response is the whole page's state.
import { listNotionPeopleAccounts, meetingsOnLocalDate, type D1Database } from "@lancerlogin/module-sdk/api";
import { readSettings } from "./admin.ts";
import { type AdminRouteContext, missedOptionProblem, readConnection, refusalProblem } from "./connection.ts";
import { channelInfo, postTitle, updatedTitle } from "./discord.ts";
import { installationId, json, object, refuse, type Database } from "./http.ts";
import { announcedRows, latestList, listInFlight, listPending, mentionEvents } from "./repost.ts";
import { assignPass, loadDay, periodKey, reassignSlot, replacementPass, reshufflePass, slotOptions, type Day, type PassResult } from "./run.ts";
import { passTimes } from "./schedule.ts";

type RunRow = { pass: "assign" | "reassign"; status: string; trigger: string; createdMs: number; skipReason: string | null; shortfall: number; discordState: string; discordMessageId: string | null; updatedMs: number };
type AssignmentRow = { id: string; choreId: string; choreName: string; slot: number; memberId: string | null; memberName: string | null; status: "assigned" | "replacement" | "reassigned" | "unfilled"; notionState: string; done: number; createdMs: number };

const channelNameMs = 60_000;
const channelNames = new Map<string, { name: string | null; at: number }>();
/** Forget kept channel names (tests). */
export const forgetChannelNames = () => channelNames.clear();

const notionProblems: Readonly<Record<string, string>> = {
  notion_token_rejected: "Notion refused LancerLogin's token, so Chore log writes are paused. An Admin can reconnect Notion in Settings > Integrations > Notion.",
  notion_access_lost: "Notion no longer lets LancerLogin open the Chore log, so writes are paused. An Admin can share the database again and verify it in Settings > Chores.",
};

function weekdayLabel(date: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
}
const shortDate = (date: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
const addDays = (date: string, days: number) => { const at = new Date(`${date}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10); };

/** The next date within a week with a required meeting, for the "No chores today" card. One Attendance read per day looked at. */
/** The next day's first required meeting that has not started yet, today included, for the Schedule card's example. */
export async function upcomingMeeting(db: Database, now: number, date: string) {
  const today = await meetingsOnLocalDate(db as unknown as D1Database, installationId, date, { requiredOnly: true });
  if (!today) return null;
  // The day's first required meeting, as the job counts from it; once it has started, the next day's.
  const first = [...today].sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt))[0];
  if (first && Date.parse(first.startsAt) > now) return { date, label: weekdayLabel(date), title: first.title, startsAt: first.startsAt };
  return nextMeeting(db, date);
}

/** The rest of this Monday-to-Sunday week, today included: each day's first required meeting, the one Chores counts from.
 * One Attendance read per day, run together. `null` when Attendance is unavailable. */
export async function weekMeetings(db: Database, date: string) {
  const weekday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  const days = Array.from({ length: 7 - weekday }, (_, add) => addDays(date, add));
  const lists = await Promise.all(days.map((day) => meetingsOnLocalDate(db as unknown as D1Database, installationId, day, { requiredOnly: true })));
  if (lists.some((list) => !list)) return null;
  return days.flatMap((day, index) => {
    const first = [...lists[index]!].sort((x, y) => Date.parse(x.startsAt) - Date.parse(y.startsAt))[0];
    return first ? [{ date: day, title: first.title, startsAt: first.startsAt }] : [];
  });
}

async function nextMeeting(db: Database, date: string) {
  for (let add = 1; add <= 7; add++) {
    const day = addDays(date, add);
    const meetings = await meetingsOnLocalDate(db as unknown as D1Database, installationId, day, { requiredOnly: true });
    if (!meetings) return null;
    const first = meetings[0];
    if (first) return { date: day, label: weekdayLabel(day), title: first.title, startsAt: first.startsAt };
  }
  return null;
}

const passView = (run: RunRow | undefined, rows: readonly AssignmentRow[]) => {
  if (!run) return null;
  const created = rows.filter((row) => row.createdMs >= run.createdMs);
  const deliverable = created.filter((row) => row.notionState !== "skipped");
  return {
    status: run.status, trigger: run.trigger, ranAtMs: run.createdMs, skipReason: run.skipReason,
    ...(run.pass === "reassign" ? { replaced: created.filter((row) => row.status === "replacement" && row.createdMs === run.createdMs).length, unfilled: run.shortfall } : {}),
    notion: {
      written: deliverable.filter((row) => row.notionState === "created").length, total: deliverable.length,
      failed: deliverable.filter((row) => row.notionState === "failed").length, uncertain: deliverable.filter((row) => row.notionState === "uncertain").length,
    },
    discord: { state: run.discordState, sentAtMs: run.discordState === "sent" ? run.updatedMs : null },
  };
};

/** The whole Today's chores state for one day. */
export async function todayView(context: AdminRouteContext, db: Database, now: number, given?: Day) {
  const day = given ?? await loadDay(db, now);
  const [runs, rows, people, connection, gates, events] = await Promise.all([
    db.prepare("SELECT pass,status,trigger,created_ms AS createdMs,skip_reason AS skipReason,shortfall,discord_state AS discordState,discord_message_id AS discordMessageId,updated_ms AS updatedMs FROM chores_runs WHERE installation_id=? AND run_date=? AND dry_run=0").bind(installationId, day.date).all<RunRow>(),
    db.prepare("SELECT id,chore_page_id AS choreId,chore_name AS choreName,slot,member_id AS memberId,member_name AS memberName,status,notion_state AS notionState,done,created_ms AS createdMs FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND retired_by IS NULL ORDER BY chore_name COLLATE NOCASE,chore_page_id,slot,created_ms")
      .bind(installationId, day.date).all<AssignmentRow>(),
    listNotionPeopleAccounts(db as unknown as D1Database, installationId).catch(() => undefined),
    readConnection(db),
    db.prepare("SELECT member_id AS memberId,kind,created_ms AS createdMs FROM chores_gate_events WHERE installation_id=? AND run_date=?").bind(installationId, day.date).all<{ memberId: string; kind: string; createdMs: number }>(),
    mentionEvents(db, day.date),
  ]);
  const runRows = runs.results ?? []; const assignments = rows.results ?? [];
  // The kiosk gate today, per member: when they were first refused, and when a coach released them.
  const gate = new Map<string, { blockedMs: number | null; releasedMs: number | null }>();
  for (const event of gates.results ?? []) {
    const entry = gate.get(event.memberId) ?? { blockedMs: null, releasedMs: null };
    if (event.kind === "blocked") entry.blockedMs = event.createdMs;
    if (event.kind === "released") entry.releasedMs = event.createdMs;
    gate.set(event.memberId, entry);
  }
  const blocking = day.settings.gateMode === "block";
  const assign = runRows.find((run) => run.pass === "assign");
  const reassign = runRows.find((run) => run.pass === "reassign");
  const matched = new Set((people ?? []).filter((person) => person.matched && person.memberId).map((person) => person.memberId!));
  const urls = new Map(day.chores.map((chore) => [chore.id, chore.url]));
  const catalogUrls = await db.prepare("SELECT page_id AS id,page_url AS url FROM chores_catalog WHERE installation_id=?").bind(installationId).all<{ id: string; url: string | null }>();
  for (const row of catalogUrls.results ?? []) if (!urls.has(row.id)) urls.set(row.id, row.url);

  // A replacement row names who it replaced: the reassigned row in the same slot.
  const replaced = new Map<string, string>();
  for (const row of assignments) if (row.status === "reassigned") replaced.set(`${row.choreId}:${row.slot}`, row.memberName ?? "");
  const live = assignments.filter((row) => row.status !== "reassigned");
  const meeting = day.meetings?.[0] ?? null;

  const view = assignments.map((row) => ({
    id: row.id, choreId: row.choreId, choreName: row.choreName, choreUrl: urls.get(row.choreId) ?? null, slot: row.slot,
    memberId: row.memberId, memberName: row.memberName, status: row.status,
    checkedIn: row.status === "unfilled" || !row.memberId ? null : day.present.has(row.memberId),
    done: row.done === 1, noNotionAccount: Boolean(row.memberId) && row.status !== "reassigned" && !matched.has(row.memberId!),
    replaces: row.status === "replacement" ? replaced.get(`${row.choreId}:${row.slot}`) ?? null : null,
    canReassign: row.status !== "reassigned" && Boolean(meeting),
    gate: row.memberId && (row.status === "assigned" || row.status === "replacement") ? gate.get(row.memberId) ?? null : null,
    // Release lets the member's next check-out through without Done; only the Don't-let-them gate refuses anyone.
    canRelease: blocking && Boolean(row.memberId) && (row.status === "assigned" || row.status === "replacement") && row.done !== 1 && !gate.get(row.memberId ?? "")?.releasedMs,
  }));

  // The channel's current name, read from Discord at most once a minute per Worker instance, since the page refreshes
  // itself while a pass is being delivered. Discord being down only loses the name.
  let channel: { id: string; name: string | null } | null = null;
  if (day.settings.discordChannelId) {
    const id = day.settings.discordChannelId;
    const kept = channelNames.get(id);
    channel = { id, name: kept && kept.at > now - channelNameMs ? kept.name : null };
    if (!kept || kept.at <= now - channelNameMs) {
      try { if (await context.services.discord.ready()) { channel.name = (await channelInfo(context.services.discord, id))?.name ?? null; channelNames.set(id, { name: channel.name, at: now }); } } catch { /* name stays unknown */ }
    }
  }

  const person = (memberId: string | null, fallback: string | null) => {
    const member = memberId ? day.roster.get(memberId) : undefined;
    return { name: member?.name ?? fallback ?? "", mention: Boolean(member?.discordUserId) };
  };
  // The assignment post as it went out: the rows the assignment pass made, whatever happened to them since.
  const firstPass = assign ? assignments.filter((row) => row.createdMs === assign.createdMs) : [];
  const byChore = new Map<string, { choreName: string; url: string | null; people: { name: string; mention: boolean }[]; unfilled: number }>();
  for (const row of firstPass) {
    const line = byChore.get(row.choreId) ?? { choreName: row.choreName, url: urls.get(row.choreId) ?? null, people: [], unfilled: 0 };
    if (row.memberId || row.memberName) line.people.push(person(row.memberId, row.memberName)); else line.unfilled++;
    byChore.set(row.choreId, line);
  }
  // The reply names what the replacement pass made, not later hand moves or a reshuffle.
  const replacements = reassign ? assignments.filter((row) => row.status === "replacement" && row.createdMs === reassign.createdMs) : [];
  const unfilledAfter = reassign ? live.filter((row) => row.status === "unfilled" && row.createdMs === reassign.createdMs && replaced.has(`${row.choreId}:${row.slot}`)) : [];
  const unfilledCounts = new Map<string, number>(); for (const row of unfilledAfter) unfilledCounts.set(row.choreName, (unfilledCounts.get(row.choreName) ?? 0) + 1);
  const preview = assign && assign.status !== "skipped" ? {
    title: postTitle(day.date), lines: [...byChore.values()], sentAtMs: assign.discordState === "sent" ? assign.updatedMs : null,
    reply: reassign && (replacements.length || unfilledAfter.length) ? {
      sentAtMs: reassign.discordState === "sent" ? reassign.updatedMs : null,
      changes: replacements.map((row) => ({ choreName: row.choreName, replacement: person(row.memberId, row.memberName), replaces: replaced.get(`${row.choreId}:${row.slot}`) ?? "" })),
      unfilled: [...unfilledCounts].map(([choreName, count]) => ({ choreName, count })),
    } : null,
  } : null;

  // Post updated list: today's chores as they stand, as a reply to the post. Mentions only holders no post announced yet.
  const listPost = latestList(events.results ?? []);
  const announced = announcedRows(runRows, assignments, events.results ?? []);
  const listLines = new Map<string, { choreName: string; url: string | null; people: { name: string; mention: boolean }[]; unfilled: number }>();
  for (const row of live) {
    const line = listLines.get(row.choreId) ?? { choreName: row.choreName, url: urls.get(row.choreId) ?? null, people: [], unfilled: 0 };
    if (row.memberId || row.memberName) { const who = person(row.memberId, row.memberName); line.people.push({ name: who.name, mention: who.mention && !announced.has(row.id) }); } else line.unfilled++;
    listLines.set(row.choreId, line);
  }
  const posted = Boolean(day.settings.discordChannelId && assign?.discordState === "sent" && assign.discordMessageId);
  const listPreview = posted && live.length ? { title: updatedTitle(day.date), lines: [...listLines.values()] } : null;

  const next = meeting ? null : await nextMeeting(db, day.date);
  // Today's times; without a meeting today, in meeting mode, the next meeting's, which the "no meeting today" card names.
  const times = passTimes(day.settings, meeting || !next ? day.meetings : [next], day.zone);
  const assignedRun = Boolean(assign && assign.status !== "skipped");
  const filled = live.filter((row) => row.status !== "unfilled").length;
  const doneOf = live.filter((row) => row.status !== "unfilled").length;
  const week = day.settings.period === "week" ? periodKey(day.date, "week") : null;
  return {
    date: day.date, weekday: weekdayLabel(day.date), enabled: day.settings.enabled,
    meeting, nextMeeting: next,
    // Today's effective times: in meeting mode, from the first required meeting's start as it is now.
    gateMode: day.settings.gateMode,
    assignTime: times?.assign ?? day.settings.assignTime, reassignTime: times?.reassign ?? day.settings.reassignTime, timeZone: day.zone,
    assign: passView(assign, assignments), reassign: passView(reassign, assignments),
    counts: { slots: live.length || day.chores.reduce((sum, chore) => sum + Math.max(1, chore.peopleNeeded), 0), filled, unfilled: live.length - filled, expected: day.expected.size, checkedIn: [...day.expected].filter((id) => day.present.has(id)).length, done: live.filter((row) => row.done === 1).length, doneOf },
    chores: day.chores,
    assignments: view,
    unmatched: [...new Map(view.filter((row) => row.noNotionAccount && row.memberId).map((row) => [row.memberId!, { memberId: row.memberId!, name: row.memberName ?? "" }])).values()],
    crewLabel: !assignedRun ? null : week ? `Week crew, ${shortDate(week)} to ${shortDate(addDays(week, 6))}` : "Crew for today",
    channel, preview,
    notionProblem: notionProblems[refusalProblem(connection) ?? ""] ?? null,
    // Verified before 1.6.0: past chores can't say Missed until the Chore log's Status has that option.
    missedOptionMissing: Boolean(missedOptionProblem(connection)),
    canRunAssign: Boolean(meeting) && !assign,
    canRunReassign: assignedRun && !reassign,
    listPost, listPreview,
    // Reshuffle chores: once chores are assigned, while Attendance can say who is checked in, when a chore isn't Done.
    canReshuffle: day.settings.enabled && assignedRun && Boolean(meeting) && day.presenceKnown && live.some((row) => row.done !== 1),
    reshuffle: { notDone: live.filter((row) => row.done !== 1).length, done: live.filter((row) => row.done === 1).length,
      free: day.eligible.filter((member) => day.present.has(member.memberId) && !live.some((row) => row.memberId === member.memberId)).length },
    canPostList: day.settings.enabled && Boolean(listPreview) && listPost?.state !== "pending",
  };
}

const passRefusal = (result: PassResult & { ok: false }) => ({
  already_run: refuse(409, "already_run", "That pass has already run today."),
  not_assigned: refuse(409, "not_assigned", "Chores haven't been assigned today yet."),
  attendance_unavailable: refuse(409, "attendance_unavailable", "Attendance is unavailable, so Chores can't see today's meeting."),
  no_meeting: refuse(409, "no_meeting", "There's no required meeting today, so there are no chores."),
  no_chores: refuse(409, "no_chores", "The Chores database has no active chores for today yet. Try again in a few minutes."),
})[result.code];

/** /admin/chores/today... */
export async function todayRoute(context: AdminRouteContext, path: string): Promise<Response | undefined> {
  const method = context.request.method;
  const { userId } = await context.requireRole(["admin", "operator"]);
  if (method !== "GET") context.requireDashboardOrigin("Use the dashboard to change Chores.");
  const db = context.db as Database; const now = Date.now();
  if (path === "/today" && method === "GET") return json(await todayView(context, db, now));

  if (path === "/today/reassign-options" && method === "GET") {
    const assignmentId = context.url.searchParams.get("assignment") ?? "";
    const day = await loadDay(db, now);
    const found = await slotOptions(db, day, assignmentId);
    if (!found) return refuse(404, "not_found", "This chore is no longer on today's list.");
    return json({ assignmentId, choreName: found.row.choreName, holder: found.row.memberName, expectedMemberId: found.row.memberId, suggested: found.options[0] ?? null, options: found.options });
  }

  if (method !== "POST") return undefined;
  const input = object(await context.json(2048));
  // While Chores is off nothing is picked or moved by hand: a run saved now would be delivered once it's turned on.
  if (path === "/today/assign" || path === "/today/reassign" || path === "/today/reassign-slot" || path === "/today/post-list" || path === "/today/reshuffle") {
    if (!(await readSettings(db, now)).enabled) return refuse(409, "chores_off", "Chores is off. An Admin can turn it on in Settings > Chores.");
  }
  if (path === "/today/assign" || path === "/today/reassign") {
    const day = await loadDay(db, now);
    if (input.date !== day.date) return refuse(409, "stale", "The day changed since the page loaded. Reload to see today's chores.");
    const result = path === "/today/assign" ? await assignPass(db, day, "manual", userId, now) : await replacementPass(db, day, "manual", userId, now);
    return result.ok ? json(await todayView(context, db, now, day)) : passRefusal(result);
  }
  if (path === "/today/reassign-slot") {
    if (typeof input.assignmentId !== "string" || typeof input.memberId !== "string" || !(typeof input.expectedMemberId === "string" || input.expectedMemberId === null)) return refuse(400, "validation", "Choose who does this chore.");
    const day = await loadDay(db, now);
    const result = await reassignSlot(db, day, { assignmentId: input.assignmentId, expectedMemberId: input.expectedMemberId as string | null, memberId: input.memberId }, userId, now);
    if (!result.ok) return refuse(result.code === "not_found" ? 404 : 409, result.code, result.reason);
    return json(await todayView(context, db, now, await loadDay(db, now, day.date)));
  }
  if (path === "/today/release") {
    const day = await loadDay(db, now);
    if (input.date !== day.date) return refuse(409, "stale", "The day changed since the page loaded. Reload to see today's chores.");
    if (typeof input.memberId !== "string" || !input.memberId || input.memberId.length > 64) return refuse(400, "validation", "Choose who to release.");
    if (day.settings.gateMode !== "block") return refuse(409, "not_blocking", "The kiosk isn't stopping anyone from checking out, so there's nothing to release.");
    const holding = await db.prepare("SELECT id FROM chores_assignments WHERE installation_id=? AND run_date=? AND dry_run=0 AND member_id=? AND status IN ('assigned','replacement') AND done=0 ORDER BY created_ms LIMIT 1")
      .bind(installationId, day.date, input.memberId).first<{ id: string }>();
    if (!holding) return refuse(409, "stale", "This member has no chore left to release today. Reload the page.");
    await db.prepare("INSERT OR IGNORE INTO chores_gate_events(installation_id,id,run_date,member_id,assignment_id,kind,actor_user_id,created_ms) VALUES (?,?,?,?,?,'released',?,?)")
      .bind(installationId, crypto.randomUUID(), day.date, input.memberId, holding.id, userId, now).run();
    return json(await todayView(context, db, now, day));
  }
  if (path === "/today/reshuffle") {
    const day = await loadDay(db, now);
    if (input.date !== day.date) return refuse(409, "stale", "The day changed since the page loaded. Reload to see today's chores.");
    const result = await reshufflePass(db, day, userId, now);
    if (!result.ok) return ({
      not_assigned: refuse(409, "not_assigned", "Chores haven't been assigned today yet."),
      attendance_unavailable: refuse(409, "attendance_unavailable", "Attendance is unavailable, so Chores can't see who is checked in."),
      nothing_to_reshuffle: refuse(409, "nothing_to_reshuffle", "Every chore today is already Done, so there's nothing to reshuffle."),
      done_stale: refuse(409, "done_stale", "Chores hasn't copied Done from Notion in the last 15 minutes, so it can't tell which chores are finished. Try again in a few minutes."),
      stale: refuse(409, "stale", "Someone else changed today's chores meanwhile. Reload and try again."),
    })[result.code];
    return json({ ...await todayView(context, db, now, await loadDay(db, now, day.date)), reshuffled: { changed: result.changed, unfilled: result.unfilled, kept: result.kept } });
  }
  if (path === "/today/post-list") {
    const day = await loadDay(db, now);
    if (input.date !== day.date) return refuse(409, "stale", "The day changed since the page loaded. Reload to see today's chores.");
    if (!day.settings.discordChannelId) return refuse(409, "no_channel", "No Discord channel is chosen. An Admin can choose one in Settings > Chores.");
    const assign = await db.prepare("SELECT discord_state AS state,discord_message_id AS messageId FROM chores_runs WHERE installation_id=? AND run_date=? AND pass='assign' AND dry_run=0").bind(installationId, day.date).first<{ state: string; messageId: string | null }>();
    if (assign?.state !== "sent" || !assign.messageId) return refuse(409, "not_posted", "Today's chores haven't been posted to Discord yet, so there's nothing to reply to.");
    // One at a time: refused while another updated list is still waiting or being sent. IDs and the date only.
    const result = await db.prepare(`INSERT INTO chores_events(installation_id,id,kind,actor_user_id,run_date,detail_json,created_ms) SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM chores_events WHERE installation_id=? AND kind IN (${listInFlight.map(() => "?").join(",")}) AND run_date=?)`)
      .bind(installationId, crypto.randomUUID(), listPending, userId, day.date, JSON.stringify({ date: day.date }), now, installationId, ...listInFlight, day.date).run();
    if (result.meta?.changes !== 1) return refuse(409, "already_posting", "An updated list is already being posted. Reload the page.");
    return json(await todayView(context, db, now, day));
  }
  if (path === "/today/retry-discord") {
    const day = await loadDay(db, now);
    if (input.date !== day.date || input.pass !== "assign" && input.pass !== "reassign") return refuse(400, "validation", "Reload the page and try again.");
    const result = await db.prepare("UPDATE chores_runs SET discord_state='pending',discord_nonce=?,next_attempt_ms=0,updated_ms=? WHERE installation_id=? AND run_date=? AND pass=? AND dry_run=0 AND discord_state IN ('uncertain','failed')")
      .bind(crypto.randomUUID().replaceAll("-", "").slice(0, 25), now, installationId, day.date, input.pass).run();
    if (result.meta?.changes !== 1) return refuse(409, "stale", "There's nothing to retry. Reload the page.");
    return json(await todayView(context, db, now, day));
  }
  return undefined;
}
