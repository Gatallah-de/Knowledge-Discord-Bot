// src/core/network.ts: what /graph format:network (and format:text) shows: the clusters worth
// drawing, each with a name, the strongest story behind each link, and the smaller links.
import { fetchTopicSubgraph, type GEdge, type GNode, type Subgraph } from "./graph.js";
import { MIN_CLUSTER, MIN_PAIR_STORIES, detectClusters, pairKey, strongestStories, type LinkStory } from "./clusters.js";
import { normalizeTopic } from "./topicMatch.js";
import { WINDOW_HOURS, type StatsWindow } from "./entityStats.js";
import { nameClusters, type ClusterNames } from "../llm/clusterNames.js";

export type NamedCluster = { key: string; name: string; members: string[] };
export type SmallLink = { a: string; b: string; weight: number };
export type Network = Subgraph & {
  topic: string;
  window: StatsWindow;
  /** Every drawn cluster, named. */
  clusters: NamedCluster[];
  /** Links among the drawn entities by weight, each with its strongest story (when one is in the window). */
  links: Array<GEdge & { story: LinkStory | null }>;
  /** Pairs not worth a cluster (one shared story), strongest first: listed, not drawn. */
  smallerLinks: SmallLink[];
  naming: Omit<ClusterNames, "names">;
};

/** Clusters of 3+ entities, and pairs that share at least MIN_PAIR_STORIES stories, are drawn. */
export function drawnClusters<C extends { members: GNode[] }>(clusters: C[], edges: GEdge[]): { drawn: C[]; rest: C[] } {
  const weight = new Map(edges.map((e) => [pairKey(e.src, e.dst), e.weight]));
  const drawn: C[] = [], rest: C[] = [];
  for (const c of clusters) {
    const pair = c.members.length === 2 && (weight.get(pairKey(c.members[0].id, c.members[1].id)) ?? 0) >= MIN_PAIR_STORIES;
    (c.members.length >= MIN_CLUSTER || pair ? drawn : rest).push(c);
  }
  return { drawn, rest };
}

export async function topicNetwork(topicIn: string, window: StatsWindow, { maxNodes = 50, now = new Date() } = {}): Promise<Network> {
  const topic = normalizeTopic(topicIn);
  const hours = WINDOW_HOURS[window];
  const full = await fetchTopicSubgraph(topic, { maxNodes, sinceHours: hours, now });

  const { drawn, rest } = drawnClusters(detectClusters(full.nodes, full.edges), full.edges);
  const keep = new Set(drawn.flatMap((c) => c.members.map((m) => m.id)));
  const nodes = full.nodes.filter((n) => keep.has(n.id));
  const edges = full.edges.filter((e) => keep.has(e.src) && keep.has(e.dst));
  // The rest: small pairs are listed as smaller links; lone entities join "also mentioned".
  const weight = new Map(full.edges.map((e) => [pairKey(e.src, e.dst), e.weight]));
  const smallerLinks = rest
    .filter((c) => c.members.length === 2)
    .map((c) => ({ a: c.members[0].label, b: c.members[1].label, weight: weight.get(pairKey(c.members[0].id, c.members[1].id)) ?? 1 }))
    .sort((x, y) => y.weight - x.weight || x.a.localeCompare(y.a));
  const lone = rest.filter((c) => c.members.length === 1).map((c) => c.members[0]);
  const alsoMentioned = [...full.alsoMentioned, ...lone].sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));

  const since = new Date(now.getTime() - hours * 3_600_000);
  const stories = await strongestStories(topic, edges, since);
  const links = [...edges]
    .sort((a, b) => b.weight - a.weight || pairKey(a.src, a.dst).localeCompare(pairKey(b.src, b.dst)))
    .map((e) => ({ ...e, story: stories.get(pairKey(e.src, e.dst)) ?? null }));

  // Name every drawn cluster, with a few titles of the stories behind its links.
  const inputs = drawn.map((c) => {
    const ids = new Set(c.members.map((m) => m.id));
    const titles = [...new Set(links.filter((l) => ids.has(l.src) && ids.has(l.dst) && l.story?.title).map((l) => l.story!.title!))];
    return { key: c.key, labels: c.members.map((m) => m.label), titles };
  });
  const { names, ...naming } = await nameClusters(topic, inputs);
  const clusters = drawn.map((c) => ({ key: c.key, name: names.get(c.key) ?? c.members[0].label, members: c.members.map((m) => m.id) }));
  return { nodes, edges, alsoMentioned, topic, window, clusters, links, smallerLinks, naming };
}
