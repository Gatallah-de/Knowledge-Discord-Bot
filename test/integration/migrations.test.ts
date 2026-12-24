import { cpSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_MIGRATIONS_DIR, MigrationError, loadMigrations, runMigrations } from "../../src/db/migrate.js";
import { createDatabase } from "../helpers/db.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((f) => f()));
});

/** Names of every migration shipped in src/db/migrations, in order. */
let ALL: string[] = [];
beforeAll(async () => {
  ALL = (await loadMigrations()).map((m) => m.name);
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

/** A migrations dir with the given shipped files (default: all of them) plus extra ones. */
function migrationsDir(extra: Record<string, string> = {}, keep?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "kb-mig-"));
  if (keep) for (const name of keep) cpSync(join(DEFAULT_MIGRATIONS_DIR, name), join(dir, name));
  else cpSync(DEFAULT_MIGRATIONS_DIR, dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) writeFileSync(join(dir, name), sql);
  return dir;
}

describe("runMigrations", () => {
  it("creates the schema on an empty database, then is a no-op", async () => {
    const { pool } = await freshDb();
    expect(await runMigrations(pool)).toEqual({ applied: ALL, alreadyApplied: 0 });
    expect(await tables(pool)).toEqual(["cluster_names", "digest_snapshots", "edges", "entity_aliases", "entity_summaries", "failed_jobs", "item_analyses", "item_entities", "item_topics", "items", "llm_calls", "nodes", "place_checks", "region_topics", "schema_migrations", "story_pair_checks", "story_summaries", "story_votes", "subscriptions", "topic_fetches", "topic_types"]);
    expect(await runMigrations(pool)).toEqual({ applied: [], alreadyApplied: ALL.length });
  });

  it("adopts a database created by the old run-schema.sql-at-boot startup", async () => {
    const { pool } = await freshDb();
    await pool.query(readFileSync(join(DEFAULT_MIGRATIONS_DIR, "0001_initial.sql"), "utf8"));
    await pool.query(`INSERT INTO items (id, source, url, raw) VALUES ('legacy', 'hn', 'https://x.example', '{}')`);
    expect((await runMigrations(pool)).applied).toEqual(ALL);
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
    expect(results.flatMap((r) => r.applied)).toEqual(ALL);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM schema_migrations");
    expect(rows[0].n).toBe(ALL.length);
  });

  it("rolls back a failing migration and does not record it", async () => {
    const { pool } = await freshDb();
    const dir = migrationsDir({ "0999_broken.sql": "CREATE TABLE half_done (id int);\nSELECT * FROM no_such_table;" });
    await expect(runMigrations(pool, { dir })).rejects.toThrow(/0999_broken\.sql failed/);
    expect(await tables(pool)).not.toContain("half_done");
    const { rows } = await pool.query("SELECT version FROM schema_migrations ORDER BY 1");
    expect(rows.map((r) => r.version)).toEqual(ALL.map((n) => n.slice(0, 4)));
  });

  it("refuses to run when an applied migration was edited", async () => {
    const { pool } = await freshDb();
    const dir = migrationsDir({ "0999_add.sql": "CREATE TABLE extra (id int);" });
    await runMigrations(pool, { dir });
    writeFileSync(join(dir, "0999_add.sql"), "CREATE TABLE extra (id bigint);");
    const err = await runMigrations(pool, { dir }).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect(err.message).toMatch(/0999_add\.sql was modified/);
  });
});

describe("0002_item_topics", () => {
  it("backfills item_topics with the query topic, not the entity terms enrichment appended", async () => {
    const { pool } = await freshDb();
    await runMigrations(pool, { dir: migrationsDir({}, ["0001_initial.sql"]) });
    await pool.query(`
      INSERT INTO items (id, source, url, raw, topics) VALUES
        ('a', 'hn', 'https://a.example', '{}', '{Rust,"tokio runtime",async}'),
        ('b', 'hn', 'https://b.example', '{}', '{}')`);
    await runMigrations(pool);
    const { rows } = await pool.query("SELECT item_id, topic FROM item_topics ORDER BY 1");
    expect(rows).toEqual([{ item_id: "a", topic: "rust" }]);
    const cols = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'items'");
    expect(cols.rows.map((r) => r.column_name)).not.toContain("topics");
    expect(cols.rows.map((r) => r.column_name)).toEqual(expect.arrayContaining(["content_hash", "enriched_hash"]));
  });
});

describe("0004_item_entities", () => {
  it("backfills entity links with the node ids the code computed then", async () => {
    // Node ids before 0020 (type and name); maintenance relinks items under today's ids.
    const { hashId } = await import("../../src/util/hashing.js");
    const entityNodeId = (e: { text: string; type: string }) => hashId(["entity", (e.type.trim() || "TERM").toLowerCase(), e.text.trim().toLowerCase()]);
    const { pool } = await freshDb();
    await runMigrations(pool, { dir: migrationsDir({}, ["0001_initial.sql", "0002_item_topics.sql", "0003_dedupe_indexes.sql"]) });
    const entities = [{ text: "WebAssembly", type: "TERM" }, { text: " Rust ", type: "" }, { text: "", type: "TERM" }];
    await pool.query("INSERT INTO items (id, source, url, raw, entities) VALUES ('e', 'hn', 'https://e.example', '{}', $1)", [
      JSON.stringify(entities),
    ]);
    await runMigrations(pool);
    const { rows } = await pool.query("SELECT entity_id FROM item_entities WHERE item_id = 'e' ORDER BY 1");
    const expected = [entityNodeId({ text: "WebAssembly", type: "TERM" }), entityNodeId({ text: "Rust", type: "TERM" })].sort();
    expect(rows.map((r) => r.entity_id)).toEqual(expected);
    const labels = await pool.query("SELECT label, type FROM nodes ORDER BY label");
    expect(labels.rows).toEqual([{ label: "Rust", type: "TERM" }, { label: "WebAssembly", type: "TERM" }]);
  });
});

describe("0005_pgvector", () => {
  it("enables the vector extension", async () => {
    const { pool } = await freshDb();
    await runMigrations(pool);
    const { rows } = await pool.query("SELECT '[1,2,3]'::vector <=> '[1,2,4]'::vector AS d");
    expect(rows[0].d).toBeGreaterThan(0);
  });
});

describe("0011_tag_feed_relevance", () => {
  it("keeps tag-feed items that Claude listed no technologies for, and only those", async () => {
    const { pool } = await freshDb();
    await runMigrations(pool);
    await pool.query(`INSERT INTO items (id, source, url, title, raw, technologies) VALUES
      ('dev', 'devto', 'https://dev.to/x', 'Hooks tips', '{}', '{}'),
      ('dev-vite', 'devto', 'https://dev.to/y', 'Vite tips', '{}', '{vite}'),
      ('gn', 'gnews', 'https://news.example/x', 'Fans react', '{}', '{}')`);
    for (const id of ["dev", "dev-vite", "gn"]) {
      await pool.query("INSERT INTO item_topics (item_id, topic, relevant) VALUES ($1, 'react', false)", [id]);
    }
    await pool.query(readFileSync(join(DEFAULT_MIGRATIONS_DIR, "0011_tag_feed_relevance.sql"), "utf8"));
    const { rows } = await pool.query("SELECT item_id, relevant FROM item_topics ORDER BY item_id");
    expect(rows).toEqual([
      { item_id: "dev", relevant: true },
      { item_id: "dev-vite", relevant: false },
      { item_id: "gn", relevant: false },
    ]);
  });
});
