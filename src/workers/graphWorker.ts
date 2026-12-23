// src/workers/graphWorker.ts
import { makeWorker } from "../queue/client.js";
import { JOBS, type GraphJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";

import { upsertNodesBatch, upsertEdgesBatch, type Relation } from "../core/graph.js";
import { findRecentItems, type WindowOpt } from "../db/items.js";
import { hashId, shortHash } from "../util/hashing.js";

/* ---------------- Tunables ---------------- */
const DEFAULT_LIMIT = 120;
const DEFAULT_HOURS_BACK = 7 * 24;   // 7 days
const NODE_CHUNK = 500;
const EDGE_CHUNK = 1500;
const MAX_RETRIES = 4;
const BASE_BACKOFF_MS = 250;

/* ---------------- Relations ---------------- */
const MENTIONS: Relation = "MENTIONS";
const CO_OCCURS: Relation = "CO_OCCURS";

/* ---------------- Helpers ---------------- */
const clamp = (n: unknown, lo: number, hi: number, dflt: number) => {
  const x = Math.floor(Number(n));
  if (!Number.isFinite(x)) return dflt;
  return Math.min(hi, Math.max(lo, x));
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function withRetry<T>(fn: () => Promise<T>, ctx: Record<string, unknown>) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err: any) {
      const code = err?.code;
      const retryable = code === "40P01" || code === "40001";
      if (!retryable || attempt >= MAX_RETRIES) {
        log.error({ ...ctx, code, err: err?.message, stack: err?.stack }, "graph:upsert:fatal");
        throw err;
      }
      const delay = BASE_BACKOFF_MS * (1 << attempt);
      log.warn({ ...ctx, code, attempt, delay }, "graph:upsert:retry");
      await sleep(delay);
      attempt++;
    }
  }
}

async function writeNodes(
  nodes: Array<{ id: string; label: string; type: string; attrs?: Record<string, unknown> }>,
  ctx: any,
) {
  if (!nodes.length) return;
  nodes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // stable order → fewer lock inversions
  for (let i = 0; i < nodes.length; i += NODE_CHUNK) {
    const slice = nodes.slice(i, i + NODE_CHUNK);
    await withRetry(() => upsertNodesBatch(slice), { ...ctx, kind: "nodes", from: i, to: i + slice.length });
  }
}

async function writeEdges(
  edges: Array<{ src: string; dst: string; relation: Relation; weight?: number }>,
  ctx: any,
) {
  if (!edges.length) return;
  edges.sort((a, b) => (a.src + a.dst + a.relation).localeCompare(b.src + b.dst + b.relation));
  for (let i = 0; i < edges.length; i += EDGE_CHUNK) {
    const slice = edges.slice(i, i + EDGE_CHUNK);
    await withRetry(() => upsertEdgesBatch(slice), { ...ctx, kind: "edges", from: i, to: i + slice.length });
  }
}

/* ---------------- Worker ---------------- */
export function startGraphWorker() {
  return makeWorker<GraphJob>(
  JOBS.BUILD_GRAPH,
  async ({ data }) => {
    const started = Date.now();

    const topic = String(data.topic ?? "").trim();
    if (!topic) {
      log.warn({ data }, "graph:skip:empty_topic");
      return;
    }

    const limit = clamp(data.limit, 1, 2000, DEFAULT_LIMIT);
    const hoursBack = clamp(data.hoursBack, 1, 60 * 24, DEFAULT_HOURS_BACK);
    const window: WindowOpt = (data.window as WindowOpt) ?? "24h";
    const sources = Array.isArray(data.sources) && data.sources.length ? data.sources : undefined;

    const ctx = { topic, limit, hoursBack, window, sources: sources ?? null };
    log.info(ctx, "graph:build:start");

    // Pull recent items that include this topic (case-insensitive)
    const items = await findRecentItems(topic, hoursBack, limit, sources);
    if (!items.length) {
      log.info(ctx, "graph:build:no_items");
      return;
    }

    // Topic node
    const topicNodeId = hashId(["topic", topic.toLowerCase()]);
    const nodes: Array<{ id: string; label: string; type: string; attrs?: Record<string, unknown> }> = [
      { id: topicNodeId, label: topic, type: "TOPIC", attrs: { kind: "query" } },
    ];

    const edges: Array<{ src: string; dst: string; relation: Relation; weight?: number }> = [];

    let entityCount = 0;
    let cooccurPairs = 0;

    for (const it of items) {
      const ents = Array.isArray(it.entities) ? it.entities : [];
      if (!ents.length) continue;

      // MENTIONS edges from topic -> each entity
      for (const e of ents) {
        const label = String(e?.text ?? "").trim();
        const etype = (String(e?.type ?? "").trim() || "TERM").toUpperCase();
        if (!label) continue;

        const eid = hashId(["entity", etype.toLowerCase(), label.toLowerCase()]);
        nodes.push({ id: eid, label, type: etype, attrs: {} });
        edges.push({ src: topicNodeId, dst: eid, relation: MENTIONS, weight: 1 });
        entityCount++;
      }

      // CO_OCCURS edges between entities within the same item
      for (let i = 0; i < ents.length; i++) {
        const li = String(ents[i]?.text ?? "").trim();
        const ti = (String(ents[i]?.type ?? "").trim() || "TERM").toUpperCase();
        if (!li) continue;
        const a = hashId(["entity", ti.toLowerCase(), li.toLowerCase()]);

        for (let j = i + 1; j < ents.length; j++) {
          const lj = String(ents[j]?.text ?? "").trim();
          const tj = (String(ents[j]?.type ?? "").trim() || "TERM").toUpperCase();
          if (!lj) continue;
          const b = hashId(["entity", tj.toLowerCase(), lj.toLowerCase()]);

          // bidirectional for convenience (your query filters will handle)
          edges.push({ src: a, dst: b, relation: CO_OCCURS, weight: 1 });
          edges.push({ src: b, dst: a, relation: CO_OCCURS, weight: 1 });
          cooccurPairs += 2;
        }
      }
    }

    // De-dupe nodes (id-based)
    const seen = new Set<string>();
    const uniqueNodes = nodes.filter((n) => {
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    });

    await writeNodes(uniqueNodes, ctx);
    await writeEdges(edges, ctx);

    log.info(
      {
        ...ctx,
        items: items.length,
        nodes_in: nodes.length,
        nodes_written: uniqueNodes.length,
        edges_in: edges.length,
        entities_seen: entityCount,
        cooccur_edges: cooccurPairs,
        topicNode: shortHash([topicNodeId]),
        tookMs: Date.now() - started,
      },
      "graph:build:done",
    );
  },
  { concurrency: 2 },
);
}
