-- When each topic was last fetched for a window with all of its type's sources. Followed
-- topics are prefetched every PREFETCH_EVERY_HOURS; /digest serves a recently fetched topic
-- from its stored, already analyzed items instead of waiting for a fresh fetch.
CREATE TABLE topic_fetches (
  topic TEXT NOT NULL,
  time_window TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (topic, time_window)
);

-- The fetch a digest's stories came from, for its footer ("fetched 40 min ago").
ALTER TABLE digest_snapshots ADD COLUMN fetched_at TIMESTAMPTZ;
