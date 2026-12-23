// scripts/checkGraph.ts
import "dotenv/config";
import { pool } from "../src/db/pg.js";

async function run(topicRaw: string) {
  const topic = topicRaw.trim();
  console.log("== Check graph for topic:", topic);

  const items = await pool.query(
    `SELECT id, title, jsonb_array_length(entities) AS ents
     FROM items
     WHERE EXISTS (
       SELECT 1 FROM item_topics t
       WHERE t.item_id = items.id AND t.topic = lower($1)
     )
     ORDER BY published_at DESC NULLS LAST
     LIMIT 10`,
    [topic],
  );
  console.log("recent items (ents count):", items.rows.map(r => r.ents));

  const node = await pool.query(
    `SELECT id FROM nodes WHERE lower(label)=lower($1) AND type='TOPIC' LIMIT 1`,
    [topic],
  );
  console.log("topic node exists?", (node.rowCount ?? 0) > 0);

  const edges = await pool.query(
    `SELECT n.label, e.weight
     FROM edges e
     JOIN nodes n ON n.id=e.dst
     WHERE e.relation='MENTIONS'
       AND e.src=(SELECT id FROM nodes WHERE lower(label)=lower($1) AND type='TOPIC' LIMIT 1)
     ORDER BY e.weight DESC
     LIMIT 10`,
    [topic],
  );
  console.log("mentions edges:", edges.rows.length);

  await pool.end();
}

run(process.argv[2] ?? "ai").catch(e => {
  console.error(e);
  process.exit(1);
});
