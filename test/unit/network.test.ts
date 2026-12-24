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
    smallerLinks: [{ a: "Israel", b: "Gaza", weight: 1 }, { a: "influenza", b: "COVID-19", weight: 1 }],
    naming: { written: 0 },
  });

  it("lists the clusters, then each link with its strongest story, then the rest", () => {
    const d = graphText(net(2)).toJSON().description!;
    expect(d).toContain("• **Team X**: X, Y, Z");
    expect(d).toContain("1. A ↔ B (3 stories): [Story 0](https://news.example/");
    expect(d).toContain("(Google News)");
    expect(d).toContain("Smaller links: Israel–Gaza, influenza–COVID-19");
    expect(d).toContain("Also mentioned: Q (1)");
  });

  it("stops adding links before Discord's limit, and says how many are left", () => {
    const d = graphText(net(40)).toJSON().description!;
    expect(d.length).toBeLessThanOrEqual(4096);
    expect(d).toMatch(/_and \d+ more_/);
  });
});

describe("what is drawn", () => {
  it("draws clusters of 3+ and pairs sharing 2+ stories; the rest are listed", async () => {
    const { drawnClusters } = await import("../../src/core/network.js");
    const c = (...ids: string[]) => ({ members: ids.map((id) => n(id, 1)) });
    const { drawn, rest } = drawnClusters(
      [c("a", "b", "c"), c("p", "q"), c("s", "t"), c("u")],
      [{ src: "q", dst: "p", weight: 2 }, { src: "s", dst: "t", weight: 1 }],
    );
    expect(drawn.map((x) => x.members.map((m) => m.id).join())).toEqual(["a,b,c", "p,q"]);
    expect(rest.map((x) => x.members.map((m) => m.id).join())).toEqual(["s,t", "u"]);
  });

  it("lists at most 10 also-mentioned entities with their story counts", async () => {
    const { alsoMentionedLine, smallerLinksLine } = await import("../../src/bot/commands/graph.js");
    const many = Array.from({ length: 14 }, (_, i) => ({ ...n(`e${i}`, 20 - i), label: `E${i}` }));
    expect(alsoMentionedLine(many)).toBe("Also mentioned: E0 (20), E1 (19), E2 (18), E3 (17), E4 (16), E5 (15), E6 (14), E7 (13), E8 (12), E9 (11) and 4 more");
    expect(smallerLinksLine([])).toBe("");
  });
});

describe("network layout", () => {
  it("keeps every label and name inside the margin, without overlaps", async () => {
    const { layoutNetwork, EDGE_MARGIN } = await import("../../src/graph/renderImage.js");
    // Like the live germany network: one big group, several small ones, long labels near the edges.
    const groups = [
      ["Alternative for Germany", "Saxony-Anhalt", "Juliana Gombe", "Angola", "Bundesrat", "Felix Cassel", "Bennet Brämer"],
      ["North Rhine-Westphalia", "Lockheed Martin", "Rafael"],
      ["Accentro", "Art-Invest", "Berlin", "Holiday Inn"],
      ["ZUGFeRD", "GoBD", "InvoiceGate"],
      ["Hamburg", "Tesla"],
      ["China", "AbbVie"],
    ];
    const nodes = groups.flat().map((l, i) => ({ id: l, label: l, weight: 1 + (i % 4) }));
    const edges = groups.flatMap((g) => g.slice(1).map((l, i) => ({ src: g[i], dst: l, weight: 2 })));
    const L = layoutNetwork(nodes, edges, {
      nodeMinRadius: 3,
      nodeMaxRadius: 16,
      clusters: groups.map((g) => ({ name: `${g[0]} and friends, a long cluster name`, members: g })),
      legend: [{ label: "place", color: "#34d399" }],
    });
    expect(L.nodes).toHaveLength(nodes.length);
    const boxes = [...L.nodes.map((n) => n.box), ...L.names.map((n) => n.box)];
    for (const b of boxes) {
      expect(b.x1).toBeGreaterThanOrEqual(EDGE_MARGIN);
      expect(b.x2).toBeLessThanOrEqual(L.width - EDGE_MARGIN);
      expect(b.y1).toBeGreaterThanOrEqual(EDGE_MARGIN);
      expect(b.y2).toBeLessThanOrEqual(L.height - EDGE_MARGIN);
    }
    const overlaps = boxes.flatMap((a, i) =>
      boxes.slice(i + 1).filter((b) => Math.min(a.x2, b.x2) > Math.max(a.x1, b.x1) && Math.min(a.y2, b.y2) > Math.max(a.y1, b.y1)),
    );
    expect(overlaps).toEqual([]);
  });
});
