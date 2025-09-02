// scripts/peekGraphQueue.ts
import "dotenv/config";
import { makeQueue } from "../src/queue/client.js";
import { JOBS } from "../src/queue/jobs.js";

async function main() {
  const { q } = makeQueue(JOBS.BUILD_GRAPH);

  const counts = await q.getJobCounts();
  console.log("job counts:", counts);

  const waiting = await q.getWaiting(0, 20);
  console.log("waiting ids:", waiting.map(j => j.id));

  const active = await q.getActive(0, 20);
  console.log("active ids:", active.map(j => j.id));

  const completed = await q.getCompleted(0, 20);
  console.log("completed last:", completed.map(j => j.id));

  process.exit(0);
}

main().catch(err => {
  console.error("peekGraphQueue error", err);
  process.exit(1);
});
