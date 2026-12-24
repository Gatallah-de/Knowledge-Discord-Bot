-- 0023: Claude's names for the clusters of a topic's network (/graph format:network). key is a
-- hash of the cluster's members, so a name is reused while they stay the same.
CREATE TABLE cluster_names (
  key            TEXT        NOT NULL,
  topic          TEXT        NOT NULL,
  prompt_version TEXT        NOT NULL,
  model          TEXT        NOT NULL,
  name           TEXT        NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key, topic, prompt_version)
);
