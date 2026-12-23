-- 0007: Claude analyses of items, cached by content.
--
-- item_analyses is keyed by (content_hash, prompt_version): the same content is never sent to
-- Claude twice for the same prompt, even if the item is deleted and ingested again.
CREATE TABLE item_analyses (
  content_hash   TEXT        NOT NULL,
  prompt_version TEXT        NOT NULL,
  model          TEXT        NOT NULL,
  result         JSONB       NOT NULL,   -- { summary, entities: [{text, type}], technologies: [] }
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (content_hash, prompt_version)
);

ALTER TABLE items
  ADD COLUMN ai_summary      TEXT,       -- Claude's one- or two-sentence summary
  ADD COLUMN technologies    TEXT[],     -- lowercase technologies the item is about (Claude)
  ADD COLUMN analysis_source TEXT;       -- 'llm' | 'heuristic'
