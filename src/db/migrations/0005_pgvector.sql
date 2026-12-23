-- 0005: enable pgvector (embeddings for topic matching, story clustering and /ask).
-- Needs a Postgres image that ships the extension: docker-compose uses pgvector/pgvector:pg16,
-- which is postgres:16 plus pgvector, so existing postgres:16 data directories work unchanged.
CREATE EXTENSION IF NOT EXISTS vector;
