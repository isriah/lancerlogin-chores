-- The assignment and replacement passes can run relative to the day's first required meeting instead of at fixed times of day.
-- Offsets are signed minutes from the meeting's start: -30 is 30 minutes before it. Existing installations stay on fixed times.
ALTER TABLE chores_settings ADD COLUMN schedule_mode TEXT NOT NULL DEFAULT 'fixed' CHECK(schedule_mode IN ('fixed', 'meeting'));
ALTER TABLE chores_settings ADD COLUMN assign_offset_minutes INTEGER NOT NULL DEFAULT -30 CHECK(typeof(assign_offset_minutes) = 'integer' AND assign_offset_minutes BETWEEN -720 AND 720);
ALTER TABLE chores_settings ADD COLUMN reassign_offset_minutes INTEGER NOT NULL DEFAULT 30 CHECK(typeof(reassign_offset_minutes) = 'integer' AND reassign_offset_minutes BETWEEN -720 AND 720);
