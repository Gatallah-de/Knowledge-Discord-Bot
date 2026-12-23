import { cpSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MIGRATIONS_DIR, MigrationError, runMigrations } from "../../src/db/migrate.js";
import { createDatabase } from "../helpers/db.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((f) => f()));
});

async function freshDb() {
  const db = await createDatabase();
  cleanups.push(db.drop);
  return db;
}

async function tables(pool: import("pg").Pool) {
  const { rows } = await pool.query<{ t: string }>(
    "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
  );
  return rows.map((r) => r.t);
}

function migrationsDirWith(extra: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "kb-mig-"));
  cpSync(DEFAULT_MIGRATIONS_DIR, dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) writeFileSync(join(dir, name), sql);
  return dir;
}

describe("runMigrations", () => {
  it("creates the schema on an empty database, then is a no-op", async () => {
    const { pool } = await freshDb();
    expect(await runMigrations(pool)).toEqual({ applied: ["0001_initial.sql"], alreadyApplied: 0 });
    expect(await tables(pool)).toEqual(["edges", "failed_jobs", "items", "nodes", "schema_migrations"]);
    expect(await runMigrations(pool)).toEqual({ applied: [], alreadyApplied: 1 });
  });

  it("adopts a database created by the old run-schema.sql-at-boot startup", async () => {
    const { pool } = await freshDb();
    await pool.query(readFileSync(join(DEFAULT_MIGRATIONS_DIR, "0001_initial.sql"), "utf8"));
    await pool.query(`INSERT INTO items (id, source, url, raw) VALUES ('legacy', 'hn', 'https://x.example', '{}')`);
    expect((await runMigrations(pool)).applied).toEqual(["0001_initial.sql"]);
    const { rows } = await pool.query("SELECT id FROM items");
    expect(rows).toEqual([{ id: "legacy" }]);
  });

  it("serializes concurrent runners: each migration is applied exactly once", async () => {
    const { url, pool } = await freshDb();
    const pg = await import("pg");
    const pools = [pool, new pg.default.Pool({ connectionString: url }), new pg.default.Pool({ connectionString: url })];
    cleanups.unshift(async () => {
      await Promise.all(pools.slice(1).map((p) => p.end()));
    });
    const results = await Promise.all(pools.map((p) => runMigrations(p)));
    expect(results.flatMap((r) => r.applied)).toEqual(["0001_initial.sql"]);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM schema_migrations");
    expect(rows[0].n).toBe(1);
  });

  it("rolls back a failing migration and does not record it", async () => {
    const { pool } = await freshDb();
    const dir = migrationsDirWith({ "0002_broken.sql": "CREATE TABLE half_done (id int);\nSELECT * FROM no_such_table;" });
    await expect(runMigrations(pool, { dir })).rejects.toThrow(/0002_broken\.sql failed/);
    expect(await tables(pool)).not.toContain("half_done");
    const { rows } = await pool.query("SELECT version FROM schema_migrations ORDER BY 1");
    expect(rows).toEqual([{ version: "0001" }]);
  });

  it("refuses to run when an applied migration was edited", async () => {
    const { pool } = await freshDb();
    const dir = migrationsDirWith({ "0002_add.sql": "CREATE TABLE extra (id int);" });
    await runMigrations(pool, { dir });
    writeFileSync(join(dir, "0002_add.sql"), "CREATE TABLE extra (id bigint);");
    const err = await runMigrations(pool, { dir }).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect(err.message).toMatch(/0002_add\.sql was modified/);
  });
});
