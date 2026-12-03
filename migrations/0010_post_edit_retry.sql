-- Retrying the edit that links the day's Discord post to its Chore log rows (Chores 1.7.0). post_retry_ms is when the
-- next try may run (Discord's Retry-After after a rate limit, a minute after anything else), and post_edit_tries counts
-- failed tries since the last edit that worked, so a post Discord keeps refusing is given up after a few.
ALTER TABLE chores_runs ADD COLUMN post_retry_ms INTEGER NOT NULL DEFAULT 0 CHECK(typeof(post_retry_ms) = 'integer');
ALTER TABLE chores_runs ADD COLUMN post_edit_tries INTEGER NOT NULL DEFAULT 0 CHECK(typeof(post_edit_tries) = 'integer' AND post_edit_tries >= 0);
