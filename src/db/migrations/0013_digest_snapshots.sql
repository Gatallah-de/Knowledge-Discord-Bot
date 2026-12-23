-- 0013: the stories a digest message showed, so its Prev/Next buttons page within the same
-- result set instead of re-running the query (new items, relevance judged since, a window
-- that moved). Refresh makes a new snapshot; maintenance deletes snapshots after 30 days.
CREATE TABLE digest_snapshots (
  id          TEXT PRIMARY KEY,
  topic       TEXT NOT NULL,
  sources     TEXT[] NOT NULL DEFAULT '{}',
  time_window TEXT NOT NULL,
  title       TEXT,
  stories     JSONB NOT NULL,            -- [{"ids": [lead, ...members]}], best first
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_digest_snapshots_created ON digest_snapshots (created_at);
