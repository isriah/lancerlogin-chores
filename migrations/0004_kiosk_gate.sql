-- Chores at the kiosk (Core 2.1.0-beta.17, module SDK 1.13.0): a check-in notice naming the member's chore, and a check-out
-- gate that can remind or refuse a member whose chore isn't Done. New and existing installations start with the notice on
-- and the gate off, so nobody is held up until an Admin chooses to.
ALTER TABLE chores_settings ADD COLUMN kiosk_notice INTEGER NOT NULL DEFAULT 1 CHECK(kiosk_notice IN (0, 1));
ALTER TABLE chores_settings ADD COLUMN gate_mode TEXT NOT NULL DEFAULT 'off' CHECK(gate_mode IN ('off', 'warn', 'block'));

-- What the gate did and who released whom, one row per member, day and kind (a repeat scan doesn't add rows). Not portable:
-- it is about today's kiosks, and it is deleted with the module's data.
CREATE TABLE chores_gate_events (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 64),
  run_date TEXT NOT NULL CHECK(run_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  member_id TEXT NOT NULL CHECK(length(member_id) BETWEEN 1 AND 64),
  assignment_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('warned', 'blocked', 'released')),
  actor_user_id TEXT,
  created_ms INTEGER NOT NULL CHECK(typeof(created_ms) = 'integer'),
  PRIMARY KEY (installation_id, id),
  UNIQUE (installation_id, run_date, member_id, kind)
);
