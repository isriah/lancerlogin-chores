-- Done credit goes to the members a shared Chore log row showed when it was ticked (Chores 1.7.1, N36). synced_members_json
-- lists the member IDs of the chore's holders, matched to a Notion account or not, as Person was last written to Notion: when
-- the row was created, or written again after a change (people_synced_rev). Chores never writes Person on a row ticked Done,
-- so a tick that reaches Chores after a later hand reassignment, replacement or reshuffle credits these members, not the
-- holders now. NULL (a row written before this migration, or one adopted from an unclear create until Person is written
-- again) credits the holders now, as before.
ALTER TABLE chores_log_rows ADD COLUMN synced_members_json TEXT CHECK(synced_members_json IS NULL OR length(synced_members_json) <= 4000 AND json_valid(synced_members_json));
