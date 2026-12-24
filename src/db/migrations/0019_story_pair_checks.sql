-- Claude's answer to "do these two articles cover the same event?", asked for article pairs
-- whose similarity alone can't tell (src/llm/sameEvent.ts). Keyed by the two articles' content
-- hashes in sorted order, so each pair is asked once per prompt version.
CREATE TABLE story_pair_checks (
  prompt_version TEXT NOT NULL,
  hash_a         TEXT NOT NULL,
  hash_b         TEXT NOT NULL,
  same           BOOLEAN NOT NULL,
  model          TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (prompt_version, hash_a, hash_b)
);
