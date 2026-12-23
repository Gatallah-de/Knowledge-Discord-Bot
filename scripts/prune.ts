import "dotenv/config";
import { env } from "../src/config/env.js";
import { pool } from "../src/db/pg.js";

// Items (and, by cascade, their duplicates, topics and entity links) older than the
// retention period; then edges not seen since, and nodes nothing refers to any more.
const d = env.RETENTION_DAYS;
await pool.query(`
  DELETE FROM items WHERE created_at < now() - interval '${d} days';
  DELETE FROM edges WHERE last_seen  < now() - interval '${d} days';
  DELETE FROM nodes n
  WHERE NOT EXISTS (SELECT 1 FROM item_entities ie WHERE ie.entity_id = n.id)
    AND NOT EXISTS (SELECT 1 FROM edges e WHERE e.src = n.id OR e.dst = n.id);
`);
console.log(`Pruned data older than ${d} days`);
await pool.end();
