// scripts/buildGraph.ts
import "dotenv/config";
import { enqueueGraph } from "../src/queue/enqueue.js";
import { closeQueues, closeRedis } from "../src/queue/client.js";

const topic = (process.argv[2] || "").trim();
if (!topic) throw new Error("Usage: tsx scripts/buildGraph.ts <topic>");

const job = await enqueueGraph(topic, { limit: 120 });
console.log("enqueued graph job", job.id);
await closeQueues();
await closeRedis();
