// Rebuild a topic's graph in-process (no queue). Usage: tsx scripts/buildGraphDirect.ts <topic>
import "dotenv/config";
import { buildTopicGraph } from "../src/core/graph.js";
import { closePool } from "../src/db/pg.js";

const topic = (process.argv[2] || "").trim();
if (!topic) throw new Error("Usage: tsx scripts/buildGraphDirect.ts <topic>");

console.log(await buildTopicGraph(topic));
await closePool();
