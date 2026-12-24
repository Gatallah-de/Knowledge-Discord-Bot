// src/core/network.ts: what /graph format:network (and format:text) shows: the linked entities,
// their clusters with names, and the strongest story behind each link.
import { fetchTopicSubgraph, type GEdge, type Subgraph } from "./graph.js";
import { MAX_NAMED_CLUSTERS, MIN_CLUSTER, detectClusters, pairKey, strongestStories, type LinkStory } from "./clusters.js";
import { normalizeTopic } from "./topicMatch.js";
import { WINDOW_HOURS, type StatsWindow } from "./entityStats.js";
import { nameClusters, type ClusterNames } from "../llm/clusterNames.js";

export type NamedCluster = { key: string; name: string; members: string[] };
export type Network = Subgraph & {
  topic: string;
  window: StatsWindow;
  clusters: NamedCluster[];
  /** Links by weight, each with its strongest story (when one is in the window). */
  links: Array<GEdge & { story: LinkStory | null }>;
  naming: Omit<ClusterNames, "names">;
};

export async function topicNetwork(topicIn: string, window: StatsWindow, { maxNodes = 50, now = new Date() } = {}): Promise<Network> {
  const topic = normalizeTopic(topicIn);
  const hours = WINDOW_HOURS[window];
  const graph = await fetchTopicSubgraph(topic, { maxNodes, sinceHours: hours, now });
  const since = new Date(now.getTime() - hours * 3_600_000);
  const stories = await strongestStories(topic, graph.edges, since);
  const links = [...graph.edges]
    .sort((a, b) => b.weight - a.weight || pairKey(a.src, a.dst).localeCompare(pairKey(b.src, b.dst)))
    .map((e) => ({ ...e, story: stories.get(pairKey(e.src, e.dst)) ?? null }));

  // Name the largest clusters, with a few titles of the stories behind their links.
  const big = detectClusters(graph.nodes, graph.edges).filter((c) => c.members.length >= MIN_CLUSTER).slice(0, MAX_NAMED_CLUSTERS);
  const inputs = big.map((c) => {
    const ids = new Set(c.members.map((m) => m.id));
    const titles = [...new Set(links.filter((l) => ids.has(l.src) && ids.has(l.dst) && l.story?.title).map((l) => l.story!.title!))];
    return { key: c.key, labels: c.members.map((m) => m.label), titles };
  });
  const { names, ...naming } = await nameClusters(topic, inputs);
  const clusters = big.map((c) => ({ key: c.key, name: names.get(c.key) ?? c.members[0].label, members: c.members.map((m) => m.id) }));
  return { ...graph, topic, window, clusters, links, naming };
}
