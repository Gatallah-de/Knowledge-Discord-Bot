import "dotenv/config";
import { env } from "../src/config/env.js";
import { pool } from "../src/db/pg.js";

const d = env.RETENTION_DAYS;
await pool.query(`
  DELETE FROM items WHERE created_at < now() - interval '${d} days';
  DELETE FROM edges WHERE last_seen   < now() - interval '${d} days';
  DELETE FROM nodes WHERE updated_at  < now() - interval '${d} days';
`);
console.log(`Pruned data older than ${d} days`);
await pool.end();
