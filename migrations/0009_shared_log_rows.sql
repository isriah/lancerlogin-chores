-- One Chore log row per chore per meeting day (Chores 1.7.0), instead of one per person. The row's Person lists everyone
-- holding the chore now; a replacement, hand reassignment or reshuffle changes Person on the same row, and one Done box
-- covers everyone on it. chores_assignments stays the per-member history (who held what, who was replaced) and the
-- fairness ledger; for a day in this layout its rows have no Chore log page of their own (notion_state 'skipped').
--
-- A day's layout is its assignment run's log_layout. Every existing run says 'person', so rows already written in the old
-- one-per-person layout keep their old behaviour (Status updates, Missed, Done) until they age out; runs planned from now on
-- say 'chore'.
--
-- people_rev moves forward whenever the day's holders of the chore change, and people_synced_rev records the revision
-- Notion last showed. The job writes Person from the holders in D1 at that moment, under a short lease, so updates to one
-- row are serialized and a later update always carries the full current list. done mirrors the row's Done box (Chores
-- never writes it); missed and missed_attempts work as on chores_assignments (migration 0008).
CREATE TABLE chores_log_rows (
  installation_id TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  run_date TEXT NOT NULL CHECK(run_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  chore_page_id TEXT NOT NULL,
  chore_name TEXT NOT NULL,
  notion_page_id TEXT,
  notion_url TEXT CHECK(notion_url IS NULL OR length(notion_url) <= 2000),
  notion_state TEXT NOT NULL DEFAULT 'pending' CHECK(notion_state IN ('pending', 'created', 'uncertain', 'failed', 'skipped')),
  people_rev INTEGER NOT NULL DEFAULT 1 CHECK(typeof(people_rev) = 'integer' AND people_rev >= 0),
  people_synced_rev INTEGER NOT NULL DEFAULT 0 CHECK(typeof(people_synced_rev) = 'integer' AND people_synced_rev >= 0),
  people_lease_ms INTEGER NOT NULL DEFAULT 0 CHECK(typeof(people_lease_ms) = 'integer'),
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0, 1)),
  done_synced_ms INTEGER CHECK(done_synced_ms IS NULL OR typeof(done_synced_ms) = 'integer'),
  missed TEXT CHECK(missed IS NULL OR missed IN ('marked', 'failed')),
  missed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(typeof(missed_attempts) = 'integer' AND missed_attempts >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(typeof(attempts) = 'integer' AND attempts >= 0),
  last_error TEXT,
  created_ms INTEGER NOT NULL CHECK(typeof(created_ms) = 'integer'),
  updated_ms INTEGER NOT NULL CHECK(typeof(updated_ms) = 'integer'),
  PRIMARY KEY(installation_id, run_date, chore_page_id)
);
CREATE INDEX chores_log_rows_page ON chores_log_rows(installation_id, notion_page_id);

-- The day's Discord post is kept current by editing it. post_body is the list the post shows now (without its "Updated"
-- line), post_covered_ms the newest assignment row the first post announced, post_edited_ms when it was last edited,
-- post_dirty that a Chore log row was written since (its link belongs in the post), and post_gone that Discord would not
-- let the post be edited (deleted, or no access), so changes go out as replies with the list instead.
ALTER TABLE chores_runs ADD COLUMN log_layout TEXT NOT NULL DEFAULT 'person' CHECK(log_layout IN ('person', 'chore'));
ALTER TABLE chores_runs ADD COLUMN post_body TEXT;
ALTER TABLE chores_runs ADD COLUMN post_covered_ms INTEGER CHECK(post_covered_ms IS NULL OR typeof(post_covered_ms) = 'integer');
ALTER TABLE chores_runs ADD COLUMN post_edited_ms INTEGER CHECK(post_edited_ms IS NULL OR typeof(post_edited_ms) = 'integer');
ALTER TABLE chores_runs ADD COLUMN post_dirty INTEGER NOT NULL DEFAULT 0 CHECK(post_dirty IN (0, 1));
ALTER TABLE chores_runs ADD COLUMN post_gone INTEGER NOT NULL DEFAULT 0 CHECK(post_gone IN (0, 1));

-- A copy of each chore page's body, for the checklist a new Chore log row starts with: edited_time is the page's
-- last_edited_time from the catalogue sweep, body_edited_time the one the copy was read at, body_json the blocks Chores
-- copies (NULL until read), and body_checked_ms when a read last failed, so a failing page is tried again only later.
ALTER TABLE chores_catalog ADD COLUMN edited_time TEXT;
ALTER TABLE chores_catalog ADD COLUMN body_json TEXT;
ALTER TABLE chores_catalog ADD COLUMN body_edited_time TEXT;
ALTER TABLE chores_catalog ADD COLUMN body_checked_ms INTEGER CHECK(body_checked_ms IS NULL OR typeof(body_checked_ms) = 'integer');
