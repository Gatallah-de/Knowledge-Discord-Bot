// src/cli/exportVotes.ts: voted digest stories as labelled evaluation items (JSON).
//
//   npm run export-votes -- [out.json]
// On the laptop: docker compose exec -T bot node dist/cli/exportVotes.js > votes.json
// Review each item and add its entities by hand before copying it into test/fixtures/eval/items.json.
import fs from "node:fs";
import { exportVotes } from "../core/votes.js";
import { closePool } from "../db/pg.js";

const out = process.argv[2];
const file = await exportVotes();
const json = JSON.stringify(file, null, 2) + "\n";
if (out) {
  fs.writeFileSync(out, json);
  console.error(`${file.items.length} labelled items written to ${out}`);
} else process.stdout.write(json);
await closePool();
