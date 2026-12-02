-- Missed chores (Chores 1.6.0): after its day, a chore whose Done is still empty says Missed in the Chore log, and says
-- Assigned or Replacement again once it is ticked. NULL for every existing row and until Missed is written; 'marked' once
-- the Chore log row says Missed; 'failed' when Notion refused the update (the row was deleted or is in the trash), never
-- tried again. Rows from the last 30 days are marked after the update, once the Chore log's Status has a Missed option.
ALTER TABLE chores_assignments ADD COLUMN missed TEXT CHECK(missed IS NULL OR missed IN ('marked', 'failed'));
