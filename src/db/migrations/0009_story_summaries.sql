-- 0009: Claude summaries of multi-article stories, cached by the articles' content.
CREATE TABLE story_summaries (
  key        TEXT        PRIMARY KEY,   -- sha256 of prompt version + sorted member content hashes
  model      TEXT        NOT NULL,
  summary    TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
