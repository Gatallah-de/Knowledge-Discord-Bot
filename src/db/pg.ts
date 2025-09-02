import { Pool } from "pg";
import { env } from "../config/env.js";

/**
 * Global Postgres connection pool.
 * Use `pool.query()` for simple queries or `pool.connect()` for transactions.
 */
export const pool = new Pool({
  connectionString: env.PG_URL,
  max: 10, // default max clients
  idleTimeoutMillis: 30_000, // how long a client can stay idle before being closed
});

/**
 * Run schema migrations (basic: executes schema.sql).
 * Called once on startup to ensure tables/indexes exist.
 */
export async function migrate(): Promise<void> {
  const fs = await import("node:fs/promises");
  const url = new URL("./schema.sql", import.meta.url);
  const sql = await fs.readFile(url, "utf8");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log("[db] Migration completed");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[db] Migration failed:", err);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Gracefully close the pool.
 * Useful on shutdown signals to avoid dangling connections.
 */
let closed = false;
export async function closePool(): Promise<void> {
  if (closed) return;
  closed = true;
  try {
    await pool.end();
    console.log("[db] Pool closed");
  } catch (err) {
    console.error("[db] Pool close error:", err);
  }
}
