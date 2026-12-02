-- Missed chores (Chores 1.6.0): after its day, a chore whose Done is still empty says Missed in the Chore log, and says
-- Assigned or Replacement again once it is ticked. `missed` is NULL for every existing row and until Missed is written;
-- 'marked' while the Chore log row says Missed; 'failed' when the row is gone from Notion (deleted, or in the trash), never
-- tried again. `missed_attempts` counts tries that found no row, so one missing row is given up only after a few runs.
-- Rows from the last 30 days are marked after the update, once the Chore log's Status has a Missed option.
ALTER TABLE chores_assignments ADD COLUMN missed TEXT CHECK(missed IS NULL OR missed IN ('marked', 'failed'));
ALTER TABLE chores_assignments ADD COLUMN missed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(typeof(missed_attempts) = 'integer' AND missed_attempts >= 0);
