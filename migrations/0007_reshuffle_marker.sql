-- Reshuffle chores: why a holder was taken off a slot. NULL for every existing row and for a replacement or hand
-- reassignment, whose Chore log row is marked "Reassigned (not checked in)". 'reshuffle' when an Operator reshuffled the
-- day's chores: that holder's Chore log row is moved to Notion's trash instead.
ALTER TABLE chores_assignments ADD COLUMN retired_by TEXT CHECK(retired_by IS NULL OR retired_by = 'reshuffle');
