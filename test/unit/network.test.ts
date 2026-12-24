import { describe, expect, it } from "vitest";
import { clusterKey, detectClusters } from "../../src/core/clusters.js";
import { clusterUserMessage, fallbackName } from "../../src/llm/clusterNames.js";
import { graphText } from "../../src/bot/commands/graph.js";
import type { Network } from "../../src/core/network.js";

const n = (id: string, weight: number, type = "ORG") => ({ id, label: id.toUpperCase(), weight, type });
// Two triangles joined by one weak link.
const nodes = [n("a", 5), n("b", 4), n("c", 3), n("x", 6), n("y", 2), n("z", 1)];
const edges = [
  { src: "a", dst: "b", weight: 3 }, { src: "b", dst: "c", weight: 3 }, { src: "a", dst: "c", weight: 3 },
  { src: "x", dst: "y", weight: 3 }, { src: "y", dst: "z", weight: 3 }, { src: "x", dst: "z", weight: 3 },
  { src: "c", dst: "x", weight: 1 },
];

describe("detectClusters", () => {
  it("splits the network into its groups, the same way every time", () => {
    const run = () => detectClusters(nodes, edges).map((c) => c.members.map((m) => m.id));
    expect(run()).toEqual([["x", "y", "z"], ["a", "b", "c"]]); // equal size: the most-mentioned first
    expect(run()).toEqual(run());
  });

  it("keys a cluster by its members, in any order", () => {
    expect(clusterKey(["b", "a"])).toBe(clusterKey(["a", "b"]));
    expect(clusterKey(["a", "b"])).not.toBe(clusterKey(["a", "c"]));
    expect(detectClusters(nodes, [])).toEqual([]);
  });
});

describe("cluster names", () => {
  it("sends each cluster's entities and a few story titles", () => {
    const msg = clusterUserMessage("germany", [{ key: "k", labels: ["A", "B", "C"], titles: ["One", "Two", "Three", "Four"] }]);
    expect(msg).toBe("topic: germany\n\ncluster 1\nentities: A, B, C\nstory: One\nstory: Two\nstory: Three");
    expect(fallbackName({ key: "k", labels: ["A", "B", "C"], titles: [] })).toBe("A · B");
  });
});

describe("graph text", () => {
  const net = (links: number): Network => ({
    topic: "demo",
    window: "7d",
    nodes,
    edges,
    alsoMentioned: [n("q", 1)],
    clusters: [{ key: "k1", name: "Team X", members: ["x", "y", "z"] }],
    links: Array.from({ length: links }, (_, i) => ({
      src: "a",
      dst: "b",
      weight: 3,
      story: { id: `s${i}`, title: `Story [${i}]`, url: `https://news.example/${"p".repeat(300)}${i}`, source: "gnews" },
    })),
    naming: { written: 0 },
  });

  it("lists the clusters, then each link with its strongest story, then the rest", () => {
    const d = graphText(net(2)).toJSON().description!;
    expect(d).toContain("• **Team X**: X, Y, Z");
    expect(d).toContain("1. A ↔ B (3 stories): [Story 0](https://news.example/");
    expect(d).toContain("(Google News)");
    expect(d).toContain("Also mentioned: Q");
  });

  it("stops adding links before Discord's limit, and says how many are left", () => {
    const d = graphText(net(40)).toJSON().description!;
    expect(d.length).toBeLessThanOrEqual(4096);
    expect(d).toMatch(/_and \d+ more_/);
  });
});
