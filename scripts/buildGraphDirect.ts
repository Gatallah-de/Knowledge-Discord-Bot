import "dotenv/config";
import { pool } from "../src/db/pg.js";
import { findRecentItems } from "../src/db/items.js";
import { upsertNodesBatch, upsertEdgesBatch } from "../src/core/graph.js";
import { createHash } from "node:crypto";

const topic = (process.argv[2] || "").trim();
if (!topic) throw new Error("Usage: tsx scripts/buildGraphDirect.ts <topic>");

const hashId = (parts: (string|number)[]) =>
  createHash("sha256").update(parts.join("|")).digest("hex");

(async () => {
  const hoursBack = 168, limit = 80;
  const items = await findRecentItems(topic, hoursBack, limit);

  const topicNodeId = hashId(["topic", topic.toLowerCase()]);
  const nodes: Array<{ id: string; label: string; type: string; attrs?: Record<string, unknown> }> = [{ id: topicNodeId, label: topic.toLowerCase(), type: "TOPIC", attrs: { kind: "query" } }];
  const edges: Array<{ src: string; dst: string; relation: "MENTIONS" | "CO_OCCURS"; weight?: number }> = [];

  for (const it of items) {
    const ents: Array<{ text: string; type: string }> = it.entities ?? [];
    for (const e of ents) {
      const eid = hashId(["entity", e.type, e.text]);
      nodes.push({ id: eid, label: e.text, type: e.type, attrs: {} });
      edges.push({ src: topicNodeId, dst: eid, relation: "MENTIONS", weight: 1 });
    }
    for (let i = 0; i < ents.length; i++) {
      for (let j = i + 1; j < ents.length; j++) {
        const a = hashId(["entity", ents[i].type, ents[i].text]);
        const b = hashId(["entity", ents[j].type, ents[j].text]);
        edges.push({ src: a, dst: b, relation: "CO_OCCURS", weight: 1 });
        edges.push({ src: b, dst: a, relation: "CO_OCCURS", weight: 1 });
      }
    }
  }

  // dedupe nodes
  const seen = new Set<string>();
  const uniqueNodes = nodes.filter(n => !seen.has(n.id) && (seen.add(n.id), true));

  await upsertNodesBatch(uniqueNodes);
  await upsertEdgesBatch(edges);

  console.log("wrote nodes:", uniqueNodes.length, "edges:", edges.length);
  await pool.end();
})();
