-- ====================================================================
-- Knowledge-Bot DB Schema (idempotent, with fixes & upkeep triggers)
-- ====================================================================

-- =========================
-- Helper: updated_at bump
-- =========================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at'
  ) THEN
    CREATE OR REPLACE FUNCTION set_updated_at()
    RETURNS TRIGGER AS $fn$
    BEGIN
      NEW.updated_at := now();
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;
  END IF;
END$$;

-- ====================================================================
-- ITEMS: normalized content from multiple sources
-- ====================================================================
CREATE TABLE IF NOT EXISTS items (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL,
  url            TEXT NOT NULL,
  canonical_url  TEXT,
  duplicate_of   TEXT REFERENCES items(id) ON DELETE SET NULL,
  canonical_hash TEXT,                         -- normalized URL hash (dedupe key)
  title          TEXT,
  author         TEXT,
  published_at   TIMESTAMPTZ,
  engagement     JSONB NOT NULL DEFAULT '{}'::jsonb,
  summary        TEXT,
  raw            JSONB NOT NULL,
  topics         TEXT[] NOT NULL DEFAULT '{}',
  entities       JSONB NOT NULL DEFAULT '[]'::jsonb,
  score          DOUBLE PRECISION,
  score_details  JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT items_no_self_duplicate CHECK (duplicate_of IS NULL OR duplicate_of <> id)
);

-- Backfill for older DBs
ALTER TABLE items
  ADD COLUMN IF NOT EXISTS canonical_url   TEXT,
  ADD COLUMN IF NOT EXISTS duplicate_of    TEXT REFERENCES items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS canonical_hash  TEXT,
  ADD COLUMN IF NOT EXISTS score_details   JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ALTER COLUMN engagement SET DEFAULT '{}'::jsonb,
  ALTER COLUMN raw        SET NOT NULL,
  ALTER COLUMN topics     SET DEFAULT '{}',
  ALTER COLUMN topics     SET NOT NULL,
  ALTER COLUMN entities   SET DEFAULT '[]'::jsonb,
  ALTER COLUMN entities   SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'items_no_self_duplicate'
  ) THEN
    ALTER TABLE items
      ADD CONSTRAINT items_no_self_duplicate
      CHECK (duplicate_of IS NULL OR duplicate_of <> id);
  END IF;
END$$;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_items_topics_gin ON items USING GIN (topics);
CREATE INDEX IF NOT EXISTS idx_items_source_lower ON items ((LOWER(source)));
CREATE INDEX IF NOT EXISTS idx_items_published_at ON items (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_items_score_desc ON items (score DESC);
CREATE INDEX IF NOT EXISTS idx_items_source_score_pub ON items (source, score DESC, published_at DESC);

-- Canonical URL & hash
CREATE INDEX IF NOT EXISTS idx_items_canonical_ci ON items ((LOWER(canonical_url)));
CREATE UNIQUE INDEX IF NOT EXISTS uq_items_primary_canonical
  ON items ((LOWER(canonical_url)))
  WHERE canonical_url IS NOT NULL AND duplicate_of IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_items_canonical_hash
  ON items (canonical_hash)
  WHERE canonical_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_items_duplicate_of ON items (duplicate_of);

-- Trigger: auto-bump updated_at
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_items_set_updated_at'
  ) THEN
    CREATE TRIGGER trg_items_set_updated_at
      BEFORE UPDATE ON items
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

-- ====================================================================
-- NODES: entities/concepts in the knowledge graph
-- ====================================================================
CREATE TABLE IF NOT EXISTS nodes (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  type       TEXT NOT NULL,
  attrs      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_nodes_label_type ON nodes (label, type);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_nodes_set_updated_at'
  ) THEN
    CREATE TRIGGER trg_nodes_set_updated_at
      BEFORE UPDATE ON nodes
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

-- ====================================================================
-- EDGES: relationships between nodes (directed)
-- ====================================================================
CREATE TABLE IF NOT EXISTS edges (
  src        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  dst        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  relation   TEXT NOT NULL,
  weight     DOUBLE PRECISION NOT NULL DEFAULT 1,
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (src, dst, relation)
);

CREATE INDEX IF NOT EXISTS idx_edges_dst_relation ON edges (dst, relation);
CREATE INDEX IF NOT EXISTS idx_edges_src_relation ON edges (src, relation);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_edges_set_updated_at'
  ) THEN
    CREATE TRIGGER trg_edges_set_updated_at
      BEFORE UPDATE ON edges
      FOR EACH ROW
      EXECUTE FUNCTION set_updated_at();
  END IF;
END$$;

-- ====================================================================
-- FAILED JOBS: capture payloads & errors
-- ====================================================================
CREATE TABLE IF NOT EXISTS failed_jobs (
  id          BIGSERIAL PRIMARY KEY,
  queue       TEXT NOT NULL,
  job_id      TEXT,
  payload     JSONB NOT NULL,
  error       TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_failed_jobs_queue_created
  ON failed_jobs (queue, created_at DESC);
