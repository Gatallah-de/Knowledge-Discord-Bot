-- 0008: item embeddings and topic relevance.
ALTER TABLE items ADD COLUMN embedding vector(384);  -- all-MiniLM-L6-v2 of title + summary
CREATE INDEX idx_items_embedding ON items USING hnsw (embedding vector_cosine_ops);

ALTER TABLE item_topics
  ADD COLUMN relevance REAL,     -- cosine similarity between the item and the topic
  ADD COLUMN relevant  BOOLEAN;  -- judged on-topic; NULL = unknown (treated as on-topic)
