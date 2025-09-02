// scripts/queryItems.ts
import "dotenv/config";               
import { pool } from "../src/db/pg.js";

async function main() {
  try {
    const res = await pool.query(
      "SELECT id, title, source, published_at FROM items ORDER BY published_at DESC LIMIT 5;"
    );
    console.log("Latest items:");
    console.table(res.rows);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Query failed:", err);
  process.exit(1);
});
