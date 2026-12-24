// src/core/clusters.ts: the groups of a topic's network that belong together (Louvain), and the
// strongest story behind each link. Claude names the groups (src/llm/clusterNames.ts).
import { createHash } from "node:crypto";
import { UndirectedGraph } from "graphology";
import louvain from "graphology-communities-louvain";
import { pool } from "../db/pg.js";
import { normalizeTopic } from "./topicMatch.js";
import type { GEdge, GNode } from "./graph.js";

/** Clusters of this many entities are drawn and named; smaller ones only as below. */
export const MIN_CLUSTER = 3;
/** A pair is drawn (and named) as a cluster when its entities share this many stories. */
export const MIN_PAIR_STORIES = 2;

export type Cluster = { key: string; members: GNode[] };

/** A deterministic RNG, so the same network always splits the same way. */
function seeded(seed = 0xc0ffee) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x1_0000_0000);
}

/** The cluster's identity: its members. A name is reused for as long as they stay the same. */
export function clusterKey(memberIds: string[]): string {
  return createHash("sha256").update([...memberIds].sort().join("\n")).digest("hex").slice(0, 32);
}

/** Louvain communities, largest first; members most-mentioned first. */
export function detectClusters(nodes: GNode[], edges: GEdge[]): Cluster[] {
  const g = new UndirectedGraph();
  for (const n of nodes) g.addNode(n.id);
  for (const e of edges) {
    if (e.src === e.dst || !g.hasNode(e.src) || !g.hasNode(e.dst) || g.hasEdge(e.src, e.dst)) continue;
    g.addEdge(e.src, e.dst, { weight: e.weight });
  }
  if (!g.size) return [];
  const community = louvain(g, { rng: seeded(), getEdgeWeight: "weight" }) as Record<string, number>;
  const groups = new Map<number, GNode[]>();
  for (const n of nodes) {
    if (!g.degree(n.id)) continue;
    const c = community[n.id];
    groups.set(c, [...(groups.get(c) ?? []), n]);
  }
  const byWeight = (a: GNode, b: GNode) => b.weight - a.weight || a.label.localeCompare(b.label);
  return [...groups.values()]
    .map((members) => members.sort(byWeight))
    .sort((a, b) => b.length - a.length || byWeight(a[0], b[0]))
    .map((members) => ({ key: clusterKey(members.map((m) => m.id)), members }));
}

export type LinkStory = { id: string; title: string | null; url: string; source: string };
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** For each link, the strongest story mentioning both entities in the window (highest score, then newest). */
export async function strongestStories(topicIn: string, edges: GEdge[], since: Date): Promise<Map<string, LinkStory>> {
  const out = new Map<string, LinkStory>();
  if (!edges.length) return out;
  const ids = [...new Set(edges.flatMap((e) => [e.src, e.dst]))];
  const { rows } = await pool.query<LinkStory & { a: string; b: string }>(
    `SELECT DISTINCT ON (a.entity_id, b.entity_id) a.entity_id AS a, b.entity_id AS b, i.id, i.title, i.url, i.source
     FROM item_topics t
     JOIN items i ON i.id = t.item_id AND i.duplicate_of IS NULL
     JOIN item_entities a ON a.item_id = i.id AND a.entity_id = ANY($2)
     JOIN item_entities b ON b.item_id = i.id AND b.entity_id = ANY($2) AND b.entity_id > a.entity_id
     WHERE t.topic = $1 AND t.relevant IS NOT FALSE AND coalesce(i.published_at, i.created_at) >= $3
     ORDER BY a.entity_id, b.entity_id, i.score DESC NULLS LAST, coalesce(i.published_at, i.created_at) DESC, i.id`,
    [normalizeTopic(topicIn), ids, since.toISOString()],
  );
  const wanted = new Set(edges.map((e) => pairKey(e.src, e.dst)));
  for (const r of rows) {
    const k = pairKey(r.a, r.b);
    if (wanted.has(k)) out.set(k, { id: r.id, title: r.title, url: r.url, source: r.source });
  }
  return out;
}
