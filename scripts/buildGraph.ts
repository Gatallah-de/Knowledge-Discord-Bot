// scripts/buildGraph.ts
import "dotenv/config";
import { makeQueue } from "../src/queue/client.js";
import { JOBS, jobKey } from "../src/queue/jobs.js";

const topic = (process.argv[2] || "").trim().toLowerCase();
if (!topic) throw new Error("Usage: tsx scripts/buildGraph.ts <topic>");

const { q } = makeQueue(JOBS.BUILD_GRAPH);
await q.add(JOBS.BUILD_GRAPH, { topic, limit: 120 }, { jobId: jobKey("graph", topic) });
console.log("enqueued", jobKey("graph", topic));
process.exit(0);
