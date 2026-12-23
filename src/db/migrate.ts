// src/db/migrate.ts
// Minimal forward-only migration runner.
// - Files: src/db/migrations/NNNN_name.sql, applied in lexical order.
// - Each file runs in its own transaction and is recorded in schema_migrations with a checksum.
// - A session advisory lock serializes concurrent runners (e.g. two containers starting at once).
// - Editing an already-applied file is an error: add a new migration instead.
//
// CLI: `node dist/db/migrate.js` (or `npm run migrate` in development).
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Pool } from "pg";

// Arbitrary constant: identifies this app's migration lock in pg_locks.
const LOCK_KEY = 4_172_026_001;
const FILE_RE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));

export type Migration = { version: string; name: string; sql: string; checksum: string };
export type MigrationResult = { applied: string[]; alreadyApplied: number };

export class MigrationError extends Error {
  override name = "MigrationError";
}

export async function loadMigrations(dir = DEFAULT_MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const seen = new Set<string>();
  const out: Migration[] = [];
  for (const name of files) {
    const m = FILE_RE.exec(name);
    if (!m) throw new MigrationError(`Bad migration file name "${name}" (expected NNNN_snake_case.sql)`);
    const version = m[1];
    if (seen.has(version)) throw new MigrationError(`Duplicate migration version ${version}`);
    seen.add(version);
    // Normalize line endings so a Windows checkout produces the same checksum.
    const sql = (await readFile(`${dir}/${name}`, "utf8")).replace(/\r\n/g, "\n");
    out.push({ version, name, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  return out;
}

export async function runMigrations(
  pool: Pool,
  opts: { dir?: string; log?: (msg: string) => void } = {},
): Promise<MigrationResult> {
  const say = opts.log ?? (() => {});
  const migrations = await loadMigrations(opts.dir);
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        checksum   TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query<{ version: string; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM schema_migrations",
    );
    const done = new Map(rows.map((r) => [r.version, r]));

    for (const r of rows) {
      if (!migrations.some((m) => m.version === r.version)) {
        throw new MigrationError(`Database has migration ${r.name}, which is missing from ${opts.dir ?? "src/db/migrations"}`);
      }
    }

    const applied: string[] = [];
    for (const m of migrations) {
      const prev = done.get(m.version);
      if (prev) {
        if (prev.checksum !== m.checksum) {
          throw new MigrationError(`Migration ${m.name} was modified after being applied; add a new migration instead`);
        }
        continue;
      }
      say(`applying ${m.name}`);
      try {
        await client.query("BEGIN");
        await client.query(m.sql);
        await client.query("INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
          m.version,
          m.name,
          m.checksum,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new MigrationError(`Migration ${m.name} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(m.name);
    }
    return { applied, alreadyApplied: done.size };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}

/* ---------------------------------- CLI ---------------------------------- */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await import("dotenv/config");
  const { pool, closePool } = await import("./pg.js");
  const { log } = await import("../util/logger.js");
  try {
    const res = await runMigrations(pool, { log: (m) => log.info(m) });
    log.info(res, "migrations complete");
  } catch (err) {
    log.error({ err }, "migrations failed");
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
