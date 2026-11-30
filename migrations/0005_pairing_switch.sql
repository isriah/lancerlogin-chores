-- A switch for pairing across teams. New and existing installations start with it on, as Chores has always paired; when an
-- Admin turns it off, the team labels stay saved but picking ignores them.
ALTER TABLE chores_settings ADD COLUMN pair_teams INTEGER NOT NULL DEFAULT 1 CHECK(pair_teams IN (0, 1));
