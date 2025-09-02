// scripts/patchSchema.ts
import "dotenv/config";
import { pool } from "../src/db/pg.js";

async function run() {
  // --- ITEMS ---
  await pool.query(`
    ALTER TABLE items
      ADD COLUMN IF NOT EXISTS canonical_url   TEXT,
      ADD COLUMN IF NOT EXISTS duplicate_of    TEXT,
      ADD COLUMN IF NOT EXISTS canonical_hash  TEXT,
      ADD COLUMN IF NOT EXISTS score_details   JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at      TIMESTAMPTZ NOT NULL DEFAULT now();
  `);

  // Safe FK for duplicate_of
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'items_duplicate_of_fkey'
      ) THEN
        ALTER TABLE items
          ADD CONSTRAINT items_duplicate_of_fkey
          FOREIGN KEY (duplicate_of) REFERENCES items(id) ON DELETE SET NULL;
      END IF;
    END$$;
  `);

  // Indexes
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_items_canonical_ci
      ON items ((LOWER(canonical_url)));
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_items_primary_canonical
      ON items ((LOWER(canonical_url)))
      WHERE canonical_url IS NOT NULL AND duplicate_of IS NULL;
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_items_canonical_hash
      ON items (canonical_hash)
      WHERE canonical_hash IS NOT NULL;
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_items_duplicate_of
      ON items (duplicate_of);
  `);

  // --- NODES ---
  await pool.query(`
    ALTER TABLE nodes
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
  `);

  // --- EDGES ---
  await pool.query(`
    ALTER TABLE edges
      ADD COLUMN IF NOT EXISTS last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
  `);

  // --- FAILED JOBS ---
  await pool.query(`
    CREATE TABLE IF NOT EXISTS failed_jobs (
      id         BIGSERIAL PRIMARY KEY,
      queue      TEXT NOT NULL,
      job_id     TEXT,
      payload    JSONB NOT NULL,
      error      TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_failed_jobs_queue_created
      ON failed_jobs (queue, created_at DESC);
  `);

  console.log("✅ Schema patch complete.");
  await pool.end();
}

run().catch((e) => {
  console.error("❌ patch failed:", e);
  process.exit(1);
});
