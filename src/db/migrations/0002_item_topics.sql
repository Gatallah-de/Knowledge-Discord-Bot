-- 0002: topics as a relation, and content hashes for change detection.
--
-- items.topics mixed the topic an item was ingested for with entity terms appended by
-- enrichment, and every re-ingest overwrote it. item_topics records only the topics an
-- item was found for, and accumulates them.

CREATE TABLE item_topics (
  item_id       TEXT        NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  topic         TEXT        NOT NULL CHECK (topic <> '' AND topic = lower(topic)),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, topic)
);

CREATE INDEX idx_item_topics_topic ON item_topics (topic, item_id);

-- Backfill: ingest always wrote the query topic first; enrichment appended after it.
INSERT INTO item_topics (item_id, topic, first_seen_at, last_seen_at)
SELECT id, lower(btrim(topics[1])), created_at, updated_at
FROM items
WHERE cardinality(topics) > 0 AND btrim(topics[1]) <> ''
ON CONFLICT DO NOTHING;

DROP INDEX IF EXISTS idx_items_topics_gin;
ALTER TABLE items DROP COLUMN topics;

-- content_hash: hash of the source-provided content (title, summary, url).
-- enriched_hash: content_hash at the time the item was last enriched.
-- An item needs enrichment when the two differ, so unchanged items are never re-analyzed.
ALTER TABLE items
  ADD COLUMN content_hash  TEXT,
  ADD COLUMN enriched_hash TEXT;
