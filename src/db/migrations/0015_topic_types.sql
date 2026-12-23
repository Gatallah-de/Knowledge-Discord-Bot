-- 0015: what kind of topic each topic is (src/core/topicType.ts). The type picks the sources
-- an ingest queries and how relevance is judged. Classified once by Claude; a user can
-- correct it with the type option of /digest and /follow (decided_by = 'user').
CREATE TABLE topic_types (
  topic          TEXT PRIMARY KEY,
  type           TEXT NOT NULL CHECK (type IN ('tech', 'news', 'gaming', 'science', 'other')),
  aliases        TEXT[] NOT NULL DEFAULT '{}',   -- other names: abbreviations, German, Arabic
  decided_by     TEXT NOT NULL CHECK (decided_by IN ('claude', 'user')),
  model          TEXT,
  prompt_version TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A digest's footer says which type it was taken for.
ALTER TABLE digest_snapshots ADD COLUMN topic_type TEXT;
