-- 👍/👎 on digest stories: one vote per user per story (its lead item) and topic; voting
-- again replaces it. /status shows the share of 👍; scripts/exportVotes.ts turns voted
-- stories into labelled items for the evaluation set.
CREATE TABLE story_votes (
  topic TEXT NOT NULL,
  lead_item_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  vote SMALLINT NOT NULL CHECK (vote IN (-1, 1)),
  snapshot_id TEXT,
  voted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (topic, lead_item_id, user_id)
);
CREATE INDEX story_votes_voted_at ON story_votes (voted_at);
