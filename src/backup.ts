// Backup versions of Chores' portable rows (chores_settings and chores_label_rules), for Core's restore.
// Version 2 (v1.1.0) added the meeting-relative schedule. A version 1 backup restores on fixed times with the default offsets,
// which is what migration 0003 gives an existing installation.
type Row = Readonly<Record<string, unknown>>;
type Tables = Readonly<Record<string, readonly Row[]>>;

export const backupVersion = 2;

/** Bring rows from an older backup version up to the current shape, as new tables; the input is not changed. */
export function normalizeBackup(tables: Tables, fromVersion: number): Tables {
  if (fromVersion >= 2) return tables;
  return { ...tables, chores_settings: (tables.chores_settings ?? []).map((row) => ({ ...row, schedule_mode: "fixed", assign_offset_minutes: -30, reassign_offset_minutes: 30 })) };
}
