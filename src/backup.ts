// Backup versions of Chores' portable rows (chores_settings and chores_label_rules), for Core's restore.
// Version 2 (v1.1.0) added the meeting-relative schedule. A version 1 backup restores on fixed times with the default offsets,
// which is what migration 0003 gives an existing installation. Version 3 (v1.2.0) added the kiosk notice and gate; older
// backups restore with the notice on and the gate off, as migration 0004 does. Version 4 (v1.3.0) added the pairing switch;
// older backups restore with pairing on, as migration 0005 does. Version 5 (v1.3.0) retired dry-run; an older backup that
// was on in dry-run restores with Chores off, as migration 0006 does, and every older backup restores with dry_run 0.
type Row = Readonly<Record<string, unknown>>;
type Tables = Readonly<Record<string, readonly Row[]>>;

export const backupVersion = 5;

/** Bring rows from an older backup version up to the current shape, as new tables; the input is not changed. */
export function normalizeBackup(tables: Tables, fromVersion: number): Tables {
  if (fromVersion >= 5) return tables;
  const schedule = fromVersion < 2 ? { schedule_mode: "fixed", assign_offset_minutes: -30, reassign_offset_minutes: 30 } : {};
  const kiosk = fromVersion < 3 ? { kiosk_notice: 1, gate_mode: "off" } : {};
  const pairing = fromVersion < 4 ? { pair_teams: 1 } : {};
  return {
    ...tables,
    chores_settings: (tables.chores_settings ?? []).map((row) => ({
      ...row, ...schedule, ...kiosk, ...pairing,
      // Any dry-run value but an explicit 0 was dry-run (the column defaulted to 1), so that installation restores off.
      ...(Number(row.dry_run ?? 1) !== 0 ? { enabled: 0 } : {}), dry_run: 0,
    })),
  };
}
