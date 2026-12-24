// src/site/cli.ts: node dist/site/cli.js <out dir>. Topics from SITE_TOPICS (default react,germany,ai).
import { buildSite } from "./build.js";
import { closePool } from "../db/pg.js";
import { closeQueues, closeRedis } from "../queue/client.js";
import { log } from "../util/logger.js";

const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: node dist/site/cli.js <out dir>");
  process.exit(2);
}
const topics = (process.env.SITE_TOPICS ?? "react,germany,ai").split(",").map((t) => t.trim()).filter(Boolean);
let code = 0;
try {
  const d = await buildSite(topics, outDir);
  log.info({ outDir, topics: d.topics.map((t) => `${t.topic}:${t.stories.length}`) }, "site:built");
} catch (err) {
  log.error({ err }, "site:failed");
  code = 1;
} finally {
  await closeQueues().catch(() => {});
  await closeRedis().catch(() => {});
  await closePool().catch(() => {});
}
process.exit(code);
