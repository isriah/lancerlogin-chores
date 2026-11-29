// The part of @lancerlogin/module-sdk/api that the plugin uses at run time. Core provides the real SDK in a composed build.
export function defineApiModule<T>(contribution: T): T { return contribution; }
/** Core's roster projection, word for word, including the columns the plugin must not pass on. */
export function listActiveRosterIdentities(db: any, installationId: string) {
  return db.prepare("SELECT id,external_id AS externalId,first_name AS firstName,last_name AS lastName,email FROM members WHERE installation_id=? AND active=1 ORDER BY last_name,first_name,id LIMIT 500").bind(installationId).all();
}
/** Core's time zone projection, word for word. */
export async function installationTimeZone(db: any, installationId: string): Promise<string> {
  const row = await db.prepare("SELECT time_zone AS timeZone FROM organization_settings WHERE installation_id=?").bind(installationId).first();
  if (!row?.timeZone) throw new Error("The installation time zone is not configured");
  return row.timeZone;
}
/**
 * Core's Attendance day projections (SDK 1.7.0), roster with labels, labels and reporting start date (SDK 1.11.0), as
 * settable fixtures. `attendance.available = false` makes the day projections answer undefined, as Core does while
 * Attendance is disabled. Meetings are keyed by local date.
 */
export const attendance: {
  available: boolean;
  meetings: Record<string, { id: string; title: string; startsAt: string; endsAt: string; required: boolean; audienceMode: "all" | "labels"; audienceLabelIds: string[] }[]>;
  present: Record<string, { memberId: string; meetingId: string; firstCheckInAt: string; checkedOut: boolean }[]>;
  expected: Record<string, { memberId: string; expected: boolean; reason: string }[]>;
} = { available: true, meetings: {}, present: {}, expected: {} };
export const roster: { members: { id: string; externalId: string; firstName: string; lastName: string; email: string | null; discordUserId: string | null; labels: { id: string; name: string }[] }[] } = { members: [] };
export const labels: { rows: { id: string; name: string; active: boolean }[] } = { rows: [] };
export const baselines: Record<string, string | null> = {};
const required = (options?: { requiredOnly?: boolean }) => (meeting: { required: boolean }) => !options?.requiredOnly || meeting.required;
export async function meetingsOnLocalDate(_db: any, _installationId: string, localDate: string, options?: { requiredOnly?: boolean }) {
  return attendance.available ? (attendance.meetings[localDate] ?? []).filter(required(options)) : undefined;
}
export async function presentMembersForDay(_db: any, _installationId: string, localDate: string, options?: { requiredOnly?: boolean }) {
  if (!attendance.available) return undefined;
  const ids = new Set((attendance.meetings[localDate] ?? []).filter(required(options)).map((meeting) => meeting.id));
  return (attendance.present[localDate] ?? []).filter((row) => ids.has(row.meetingId));
}
export async function expectedMembersForDay(_db: any, _installationId: string, localDate: string) {
  return attendance.available ? attendance.expected[localDate] ?? [] : undefined;
}
export async function listActiveRosterWithLabels(_db: any, _installationId: string, _localDate: string) { return roster.members; }
export async function listLabels(_db: any, _installationId: string) { return labels.rows; }
export async function reportingStartDate(_db: any, _installationId: string, moduleId: string) { return baselines[moduleId] ?? null; }

// Core's report helpers. tests/reports.test.ts supplies its own; other tests only need the names to load src/reports.ts.
const report = (name: string) => (...args: unknown[]) => {
  const sdk = (globalThis as Record<string, any>).__choresReportSdk;
  if (!sdk?.[name]) throw new Error(`${name} is not stubbed in this test`);
  return sdk[name](...args);
};
export const reportRosterData = report("reportRosterData");
export const reportMemberValues = report("reportMemberValues");
export const reportMemberIncluded = report("reportMemberIncluded");
export const reportRow = report("reportRow");
export const filterAndSortReportRows = report("filterAndSortReportRows");

/** Core's people matching (SDK 1.10.0). A test sets `peopleAccounts.rows`; undefined is "no verified People database". */
export const peopleAccounts: { rows: { memberId: string | null; externalId: string; name: string; notionUserId: string; matched: boolean }[] | undefined } = { rows: undefined };
export async function listNotionPeopleAccounts(_db: any, _installationId: string) { return peopleAccounts.rows; }
