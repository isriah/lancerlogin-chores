-- Dry-run is retired for Preview chores, which shows what a run would pick without saving anything. An installation that
-- was on in dry-run is switched off, so the update never starts writing to Notion or posting to Discord by itself; an Admin
-- previews and turns Chores on. The revision moves so an open settings page reloads before it can save. The dry_run column
-- and earlier dry-run rows stay: every live query filters on dry_run=0, so they never count.
UPDATE chores_settings SET enabled = 0, revision = revision + 1 WHERE dry_run = 1 AND enabled = 1;
UPDATE chores_settings SET dry_run = 0 WHERE dry_run <> 0;
