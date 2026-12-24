// src/graph/renderImage.ts: the network image of /graph format:network.
//
// Each connected group is laid out on its own (ForceAtlas2) and gets a cell of the image in
// proportion to its size, so small groups aren't squeezed into a corner. Cluster names go just
// above their clusters; then every node gets a label at the first spot around it that overlaps
// no other label, name or node and stays inside the image's margin.
import { createCanvas, type CanvasRenderingContext2D } from "canvas";
import { UndirectedGraph } from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";

export type GNode = { id: string; label: string; weight?: number; color?: string };
export type GEdge = { src: string; dst: string; weight?: number };

export type RenderOpts = {
  width?: number;
  height?: number;
  padding?: number;
  nodeMinRadius?: number;
  nodeMaxRadius?: number;
  edgeMinOpacity?: number;
  edgeMaxOpacity?: number;
  maxLabelLen?: number;
  minLabelGap?: number; // px between label boxes
  /** Groups to name on the image, just above their members. */
  clusters?: Array<{ name: string; members: string[] }>;
  /** Color key drawn in the top-left corner. */
  legend?: Array<{ label: string; color: string }>;
};

const dflt: Required<RenderOpts> = {
  width: 1280,
  height: 720,
  padding: 48,
  nodeMinRadius: 5,
  nodeMaxRadius: 20,
  edgeMinOpacity: 0.25,
  edgeMaxOpacity: 0.6,
  maxLabelLen: 28,
  minLabelGap: 6,
  clusters: [],
  legend: [],
};

const DEFAULT_NODE = "#a78bfa";
const BG = "#0f1115";
/** No label or name comes closer than this to the image's edge. */
export const EDGE_MARGIN = 8;
const LEGEND_H = 28;

export type Box = { x1: number; y1: number; x2: number; y2: number };
export type Placed = {
  nodes: Array<{ id: string; x: number; y: number; r: number; color: string; label: string; font: number; box: Box }>;
  names: Array<{ name: string; box: Box }>;
  edges: Array<{ src: string; dst: string; weight: number }>;
  width: number;
  height: number;
  top: number;
};

function scale(val: number, min: number, max: number, a = 0, b = 1) {
  if (!(isFinite(min) && isFinite(max)) || max <= min) return (a + b) / 2;
  return a + ((val - min) / (max - min)) * (b - a);
}

function ellipsize(s: string, maxLen: number) {
  if (!s) return s;
  return s.length <= maxLen ? s : s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + "…";
}

// simple deterministic RNG for stable layouts
function makeRng(seed = 0xc0ffee) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

const overlapArea = (a: Box, b: Box, gap = 0) =>
  Math.max(0, Math.min(a.x2, b.x2 + gap) - Math.max(a.x1, b.x1 - gap)) *
  Math.max(0, Math.min(a.y2, b.y2 + gap) - Math.max(a.y1, b.y1 - gap));

/** The connected groups of the graph, largest first. */
function components(g: UndirectedGraph): string[][] {
  const seen = new Set<string>();
  const out: string[][] = [];
  g.forEachNode((start) => {
    if (seen.has(start)) return;
    const comp: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const n = stack.pop()!;
      comp.push(n);
      g.forEachNeighbor(n, (m) => {
        if (!seen.has(m)) { seen.add(m); stack.push(m); }
      });
    }
    out.push(comp);
  });
  return out.sort((a, b) => b.length - a.length);
}

/** A group's own layout, as positions centered on 0 with the larger extent 2 (or a point). */
function layoutGroup(g: UndirectedGraph, members: string[]): Map<string, [number, number]> {
  const pos = new Map<string, [number, number]>();
  if (members.length === 1) return pos.set(members[0], [0, 0]);
  if (members.length === 2) return pos.set(members[0], [-1, 0]).set(members[1], [1, 0]);
  const sub = new UndirectedGraph();
  const rnd = makeRng(0xc0ffee);
  members.forEach((n, i) => {
    const t = (2 * Math.PI * i) / members.length;
    sub.addNode(n, { x: Math.cos(t) * 10 + (rnd() - 0.5), y: Math.sin(t) * 10 + (rnd() - 0.5) });
  });
  g.forEachEdge((_e, a: any, s: string, d: string) => {
    if (sub.hasNode(s) && sub.hasNode(d) && !sub.hasEdge(s, d)) sub.addEdge(s, d, { weight: Number(a.weight ?? 1) });
  });
  (forceAtlas2 as any).assign(sub, {
    iterations: members.length > 40 ? 1200 : 600,
    settings: { gravity: 0.7, scalingRatio: 7, barnesHutOptimize: members.length > 40, linLogMode: true, slowDown: 2 },
  });
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  sub.forEachNode((_n, a: any) => {
    minX = Math.min(minX, a.x); maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y); maxY = Math.max(maxY, a.y);
  });
  const ext = Math.max(maxX - minX, maxY - minY) || 1;
  sub.forEachNode((n, a: any) => pos.set(n, [((a.x - minX) * 2) / ext - (maxX - minX) / ext, ((a.y - minY) * 2) / ext - (maxY - minY) / ext]));
  return pos;
}

/** Split a rectangle among weighted items, alternating along its longer side (a slice treemap). */
function cells(items: Array<{ key: number; weight: number }>, r: Box, out = new Map<number, Box>()): Map<number, Box> {
  if (!items.length) return out;
  if (items.length === 1) return out.set(items[0].key, r);
  const total = items.reduce((s, i) => s + i.weight, 0);
  let acc = 0, k = 0;
  while (k < items.length - 1 && acc + items[k].weight <= total / 2) acc += items[k++].weight;
  if (k === 0) acc = items[k++].weight;
  const f = acc / total;
  const [a, b] = [items.slice(0, k), items.slice(k)];
  if (r.x2 - r.x1 >= (r.y2 - r.y1) * 1.6) {
    const x = r.x1 + (r.x2 - r.x1) * f;
    cells(a, { ...r, x2: x }, out); cells(b, { ...r, x1: x }, out);
  } else {
    const y = r.y1 + (r.y2 - r.y1) * f;
    cells(a, { ...r, y2: y }, out); cells(b, { ...r, y1: y }, out);
  }
  return out;
}

/** Where everything goes: nodes, cluster names and labels, in pixels. */
export function layoutNetwork(nodes: GNode[], edges: GEdge[], opts: RenderOpts = {}, ctx?: CanvasRenderingContext2D): Placed {
  const O = { ...dflt, ...opts };
  const W = O.width, H = O.height, P = O.padding;
  const TOP = P + (O.legend.length ? LEGEND_H : 0);
  const measure = ctx ?? createCanvas(10, 10).getContext("2d");

  const g = new UndirectedGraph();
  for (const n of nodes) if (!g.hasNode(n.id)) g.addNode(n.id, { label: n.label ?? n.id, weight: n.weight ?? 1, color: n.color ?? DEFAULT_NODE });
  for (const e of edges) {
    if (e.src === e.dst || !g.hasNode(e.src) || !g.hasNode(e.dst) || g.hasEdge(e.src, e.dst)) continue;
    g.addEdge(e.src, e.dst, { weight: Number.isFinite(e.weight) ? (e.weight as number) : 1 });
  }
  // Only nodes with an edge are drawn (the caller lists the others as "also mentioned").
  g.filterNodes((n) => g.degree(n) === 0).forEach((n) => g.dropNode(n));
  const placed: Placed = { nodes: [], names: [], edges: [], width: W, height: H, top: TOP };
  if (!g.order) return placed;

  // Each group in its own cell, in proportion to its size (pairs need room for two labels).
  const groups = components(g);
  const area: Box = { x1: P, y1: TOP, x2: W - P, y2: H - P };
  const cellOf = cells(groups.map((c, i) => ({ key: i, weight: c.length + 2 })), area);
  const xy = new Map<string, [number, number]>();
  groups.forEach((members, i) => {
    const c = cellOf.get(i)!;
    const pos = layoutGroup(g, members);
    // Room inside the cell for labels beside the outer nodes, and for the name above.
    const mx = Math.min(90, (c.x2 - c.x1) * 0.22);
    const myTop = Math.min(34, (c.y2 - c.y1) * 0.25);
    const myBottom = Math.min(26, (c.y2 - c.y1) * 0.2);
    const w = c.x2 - c.x1 - 2 * mx, h = c.y2 - c.y1 - myTop - myBottom;
    const xs = [...pos.values()].map((p) => p[0]), ys = [...pos.values()].map((p) => p[1]);
    const ex = (Math.max(...xs) - Math.min(...xs)) / 2 || 1e-6, ey = (Math.max(...ys) - Math.min(...ys)) / 2 || 1e-6;
    // Fit the cell, stretched at most 1.8 times more along one axis; small groups don't spread
    // across a big cell.
    const cap = 70 * Math.sqrt(members.length);
    let sx = Math.min(w / 2 / ex, cap), sy = Math.min(h / 2 / ey, cap);
    sx = Math.min(sx, sy * 1.8);
    sy = Math.min(sy, sx * 1.8);
    const cx = (c.x1 + mx + c.x2 - mx) / 2, cy = (c.y1 + myTop + c.y2 - myBottom) / 2;
    const ox = (Math.max(...xs) + Math.min(...xs)) / 2, oy = (Math.max(...ys) + Math.min(...ys)) / 2;
    for (const [n, [x, y]] of pos) xy.set(n, [cx + (x - ox) * sx, cy + (y - oy) * sy]);
  });

  let nMin = Infinity, nMax = -Infinity;
  g.forEachNode((_n, a: any) => { nMin = Math.min(nMin, a.weight); nMax = Math.max(nMax, a.weight); });
  const radius = (w: number) => Math.max(O.nodeMinRadius, Math.min(O.nodeMaxRadius, scale(w, nMin, nMax, O.nodeMinRadius, O.nodeMaxRadius)));

  // Obstacles: every node circle, then names and labels as they are placed.
  const circles = new Map<string, Box>();
  for (const [n, [x, y]] of xy) {
    const r = radius(Number(g.getNodeAttribute(n, "weight")));
    circles.set(n, { x1: x - r, y1: y - r, x2: x + r, y2: y + r });
  }
  const taken: Box[] = [];
  const inside = (b: Box) => b.x1 >= EDGE_MARGIN && b.x2 <= W - EDGE_MARGIN && b.y1 >= (O.legend.length ? LEGEND_H + 4 : EDGE_MARGIN) && b.y2 <= H - EDGE_MARGIN;
  const clamp = (b: Box): Box => {
    const w = b.x2 - b.x1, h = b.y2 - b.y1;
    const x = Math.min(Math.max(b.x1, EDGE_MARGIN), W - EDGE_MARGIN - w);
    const y = Math.min(Math.max(b.y1, O.legend.length ? LEGEND_H + 4 : EDGE_MARGIN), H - EDGE_MARGIN - h);
    return { x1: x, y1: y, x2: x + w, y2: y + h };
  };
  const cost = (b: Box, own?: string) => {
    let c = 0;
    for (const t of taken) c += overlapArea(b, t, O.minLabelGap);
    for (const [n, circle] of circles) if (n !== own) c += overlapArea(b, circle, 2);
    return c;
  };
  /** The first spot without overlaps inside the margin, else the least-overlapping one. */
  const choose = (spots: Box[], own?: string): Box => {
    const ok = spots.filter(inside);
    const free = ok.find((b) => cost(b, own) === 0);
    if (free) return free;
    const pool = (ok.length ? ok : spots.map(clamp));
    return pool.reduce((best, b) => (cost(b, own) < cost(best, own) ? b : best));
  };

  // Cluster names, just above the cluster (or below it, or beside it).
  for (const c of O.clusters) {
    const pts = c.members.map((m) => xy.get(m)).filter((p): p is [number, number] => !!p);
    if (pts.length < 2) continue;
    (measure as any).font = "italic 15px sans-serif";
    const name = ellipsize(c.name, 48);
    const w = (measure.measureText(name).width as number) + 2, h = 18;
    const x1 = Math.min(...pts.map((p) => p[0])), x2 = Math.max(...pts.map((p) => p[0]));
    const y1 = Math.min(...pts.map((p) => p[1])), y2 = Math.max(...pts.map((p) => p[1]));
    const cx = (x1 + x2) / 2 - w / 2, R = O.nodeMaxRadius;
    const at = (x: number, y: number): Box => ({ x1: x, y1: y, x2: x + w, y2: y + h });
    const box = choose([
      at(cx, y1 - R - h - 8), at(cx, y1 - R - h - 26), at(cx, y2 + R + 26), at(x2 + R + 10, (y1 + y2) / 2 - h / 2), at(x1 - R - 10 - w, (y1 + y2) / 2 - h / 2),
    ]);
    taken.push(box);
    placed.names.push({ name, box });
  }

  // Labels, most-mentioned first: below, above, right, left, then the diagonals, further out each round.
  const order = [...xy.keys()].sort((a, b) => Number(g.getNodeAttribute(b, "weight")) - Number(g.getNodeAttribute(a, "weight")));
  for (const n of order) {
    const [x, y] = xy.get(n)!;
    const w8 = Number(g.getNodeAttribute(n, "weight"));
    const r = radius(w8);
    const font = Math.round(scale(w8, nMin, nMax, 12, 15));
    (measure as any).font = `${font}px sans-serif`;
    const label = ellipsize(String(g.getNodeAttribute(n, "label")), O.maxLabelLen);
    const w = Math.max(10, measure.measureText(label).width as number), h = font + 3;
    const spots: Box[] = [];
    for (const d of [4, 14, 28]) {
      const gap = r + d;
      for (const [sx, sy] of [
        [x - w / 2, y + gap], [x - w / 2, y - gap - h], [x + gap, y - h / 2], [x - gap - w, y - h / 2],
        [x + gap * 0.7, y + gap * 0.7], [x - gap * 0.7 - w, y + gap * 0.7], [x + gap * 0.7, y - gap * 0.7 - h], [x - gap * 0.7 - w, y - gap * 0.7 - h],
      ]) spots.push({ x1: sx, y1: sy, x2: sx + w, y2: sy + h });
    }
    const box = choose(spots, n);
    taken.push(box);
    placed.nodes.push({ id: n, x, y, r, color: String(g.getNodeAttribute(n, "color")), label, font, box });
  }
  g.forEachEdge((_e, a: any, s: string, d: string) => placed.edges.push({ src: s, dst: d, weight: Number(a.weight ?? 1) }));
  return placed;
}

export async function renderGraphPNG(nodes: GNode[], edges: GEdge[], opts: RenderOpts = {}): Promise<Buffer> {
  const O = { ...dflt, ...opts };
  const canvas = createCanvas(O.width, O.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, O.width, O.height);
  const L = layoutNetwork(nodes, edges, O, ctx);
  if (!L.nodes.length) {
    ctx.fillStyle = "#cbd5e1"; ctx.font = "20px sans-serif";
    ctx.fillText("No data to render.", 50, 80);
    return canvas.toBuffer("image/png");
  }
  const at = new Map(L.nodes.map((n) => [n.id, n]));

  // Links, neutral, stronger ones more opaque.
  const ws = L.edges.map((e) => e.weight);
  const eMin = Math.min(...ws), eMax = Math.max(...ws);
  ctx.lineWidth = 1;
  for (const e of L.edges) {
    const a = at.get(e.src)!, b = at.get(e.dst)!;
    ctx.strokeStyle = `rgba(148,163,184,${scale(e.weight, eMin, eMax, O.edgeMinOpacity, O.edgeMaxOpacity).toFixed(3)})`;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  // Nodes, colored by entity type.
  for (const n of L.nodes) {
    ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
    ctx.fillStyle = n.color; ctx.globalAlpha = 0.9; ctx.fill(); ctx.globalAlpha = 1;
  }
  // Names and labels, outlined against the background.
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(15,17,21,0.92)";
  ctx.font = "italic 15px sans-serif";
  for (const c of L.names) {
    ctx.strokeText(c.name, c.box.x1, c.box.y1);
    ctx.fillStyle = "rgba(226,232,240,0.62)";
    ctx.fillText(c.name, c.box.x1, c.box.y1);
  }
  for (const n of L.nodes) {
    ctx.font = `${n.font}px sans-serif`;
    ctx.strokeText(n.label, n.box.x1, n.box.y1);
    ctx.fillStyle = n.color;
    ctx.fillText(n.label, n.box.x1, n.box.y1);
  }
  // Legend.
  if (O.legend.length) {
    ctx.font = "13px sans-serif";
    ctx.textBaseline = "middle";
    let x = 14;
    for (const l of O.legend) {
      const w = ctx.measureText(l.label).width + 22;
      ctx.fillStyle = "rgba(15,17,21,0.85)"; ctx.fillRect(x - 4, 6, w + 4, 22);
      ctx.beginPath(); ctx.arc(x + 6, 17, 6, 0, Math.PI * 2); ctx.fillStyle = l.color; ctx.fill();
      ctx.fillStyle = "#cbd5e1"; ctx.fillText(l.label, x + 17, 17);
      x += w + 10;
    }
  }
  return canvas.toBuffer("image/png");
}
