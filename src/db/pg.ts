import pg from "pg";
import { env } from "../config/env.js";

/**
 * Global Postgres connection pool.
 * Use `pool.query()` for simple queries or `pool.connect()` for transactions.
 * Schema changes live in src/db/migrations (see migrate.ts).
 */
export const pool = new pg.Pool({
  connectionString: env.PG_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
});

let closed = false;
/** Gracefully close the pool (idempotent). */
export async function closePool(): Promise<void> {
  if (closed) return;
  closed = true;
  await pool.end();
}
