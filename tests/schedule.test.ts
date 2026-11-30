// When the passes are due: fixed times, or offsets from the day's first required meeting; and old backups. Synthetic data only.
import "./helpers/sdk-hooks.ts";
import test from "node:test";
import assert from "node:assert/strict";
const { passTimes } = await import("../src/schedule.ts");
const { backupVersion, normalizeBackup } = await import("../src/backup.ts");

const zone = "America/New_York";
const fixed = { scheduleMode: "fixed" as const, assignTime: "15:00", reassignTime: "15:30", assignOffsetMinutes: -30, reassignOffsetMinutes: 30 };
const meeting = { ...fixed, scheduleMode: "meeting" as const };

test("fixed mode uses the saved times, with or without a meeting", () => {
  assert.deepEqual(passTimes(fixed, undefined, zone), { assign: "15:00", reassign: "15:30" });
  assert.deepEqual(passTimes(fixed, [], zone), { assign: "15:00", reassign: "15:30" });
});

test("meeting mode counts from the first required meeting's start, in the installation's time zone", () => {
  // 18:00 and 22:00 UTC on 2026-11-30 are 1:00 PM and 5:00 PM in New York; the earlier one counts, whatever the order.
  const meetings = [{ startsAt: "2026-11-30T22:00:00.000Z" }, { startsAt: "2026-11-30T18:00:00.000Z" }];
  assert.deepEqual(passTimes(meeting, meetings, zone), { assign: "12:30", reassign: "13:30" });
  assert.deepEqual(passTimes({ ...meeting, assignOffsetMinutes: 0, reassignOffsetMinutes: 90 }, meetings, zone), { assign: "13:00", reassign: "14:30" });
});

test("meeting mode has nothing due without a meeting, and holds times inside the day", () => {
  assert.equal(passTimes(meeting, [], zone), undefined);
  assert.equal(passTimes(meeting, undefined, zone), undefined, "Attendance unavailable");
  // 12:20 AM and 11:50 PM local.
  assert.deepEqual(passTimes(meeting, [{ startsAt: "2026-11-30T05:20:00.000Z" }], zone), { assign: "00:00", reassign: "00:50" });
  assert.deepEqual(passTimes({ ...meeting, assignOffsetMinutes: 0, reassignOffsetMinutes: 30 }, [{ startsAt: "2026-12-01T04:50:00.000Z" }], zone), { assign: "23:50", reassign: "23:55" });
});

test("older backups restore on fixed times with the default offsets, the kiosk notice on, the gate off and pairing on", async () => {
  assert.equal(backupVersion, 5);
  const manifest = (await import("../src/manifest.ts")).default;
  const api = (await import("../src/api.ts")).default as { backup: { version: number } };
  assert.deepEqual([manifest.backup.version, api.backup.version], [backupVersion, backupVersion], "the manifest, the backup adapter and backup.ts agree");
  const tables = normalizeBackup({ chores_settings: [{ installation_id: "primary", assign_time: "16:00", reassign_time: "16:30" }], chores_label_rules: [] }, 1);
  assert.deepEqual(tables.chores_settings, [{ installation_id: "primary", assign_time: "16:00", reassign_time: "16:30", schedule_mode: "fixed", assign_offset_minutes: -30, reassign_offset_minutes: 30, kiosk_notice: 1, gate_mode: "off", pair_teams: 1, enabled: 0, dry_run: 0 }]);
  const v2 = normalizeBackup({ chores_settings: [{ installation_id: "primary", schedule_mode: "meeting", assign_offset_minutes: -10, reassign_offset_minutes: 20 }] }, 2);
  assert.deepEqual(v2.chores_settings, [{ installation_id: "primary", schedule_mode: "meeting", assign_offset_minutes: -10, reassign_offset_minutes: 20, kiosk_notice: 1, gate_mode: "off", pair_teams: 1, enabled: 0, dry_run: 0 }], "a version 2 backup keeps its schedule; a row without dry_run was in dry-run (the default) and restores off");
  const v3 = normalizeBackup({ chores_settings: [{ installation_id: "primary", kiosk_notice: 0, gate_mode: "block" }] }, 3);
  assert.deepEqual(v3.chores_settings, [{ installation_id: "primary", kiosk_notice: 0, gate_mode: "block", pair_teams: 1, enabled: 0, dry_run: 0 }], "a version 3 backup keeps its kiosk settings and pairs");
  // Version 4 and older: a backup taken in dry-run restores with Chores off; every row restores with dry_run 0.
  const v4 = normalizeBackup({ chores_settings: [{ installation_id: "primary", enabled: 1, dry_run: 1, pair_teams: 0 }, { installation_id: "other", enabled: 1, dry_run: 0, pair_teams: 1 }] }, 4);
  assert.deepEqual(v4.chores_settings, [{ installation_id: "primary", enabled: 0, dry_run: 0, pair_teams: 0 }, { installation_id: "other", enabled: 1, dry_run: 0, pair_teams: 1 }]);
  const current = { chores_settings: [{ installation_id: "primary", enabled: 1, dry_run: 0, schedule_mode: "meeting", assign_offset_minutes: -10, reassign_offset_minutes: 20, kiosk_notice: 0, gate_mode: "block", pair_teams: 0 }] };
  assert.deepEqual(normalizeBackup(structuredClone(current), 5), current, "a current backup is left alone");
});
