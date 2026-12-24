// src/graph/renderImage.ts
import { createCanvas } from "canvas";
import { UndirectedGraph } from "graphology";
import forceAtlas2 from "graphology-layout-forceatlas2";
import louvain from "graphology-communities-louvain";

export type GNode = { id: string; label: string; weight?: number };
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
  minLabelGap?: number;        // px between label bboxes
};

const dflt: Required<RenderOpts> = {
  width: 1280,
  height: 720,
  padding: 56,
  nodeMinRadius: 5,
  nodeMaxRadius: 20,
  edgeMinOpacity: 0.10,
  edgeMaxOpacity: 0.30,
  maxLabelLen: 28,
  minLabelGap: 6,
};

const PALETTE = [
  "#60a5fa", "#f472b6", "#34d399", "#fca5a5", "#f59e0b",
  "#a78bfa", "#22d3ee", "#fb7185", "#93c5fd", "#86efac",
];

function scale(val: number, min: number, max: number, a = 0, b = 1) {
  if (!(isFinite(min) && isFinite(max)) || max <= min) return (a + b) / 2;
  const t = (val - min) / (max - min);
  return a + t * (b - a);
}

function ellipsize(s: string, maxLen: number) {
  if (!s) return s;
  return s.length <= maxLen ? s : s.slice(0, Math.max(0, maxLen - 1)).trimEnd() + "…";
}

// simple deterministic RNG for stable layouts
function makeRng(seed = 0xC0FFEE) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

export async function renderGraphPNG(
  nodes: GNode[],
  edges: GEdge[],
  opts: RenderOpts = {},
): Promise<Buffer> {
  const O = { ...dflt, ...opts };

  // 1) Build graph
  const g = new UndirectedGraph({ multi: false, allowSelfLoops: false });

  for (const n of nodes) {
    g.addNode(n.id, { label: n.label ?? n.id, weight: n.weight ?? 1 });
  }
  for (const e of edges) {
    if (e.src === e.dst) continue;
    if (g.hasNode(e.src) && g.hasNode(e.dst)) {
      const w = Number.isFinite(e.weight) ? (e.weight as number) : 1;
      if (!g.hasEdge(e.src, e.dst)) g.addEdge(e.src, e.dst, { weight: w });
    }
  }

  // 2) Only nodes with an edge are drawn (the caller lists the others as "also mentioned").
  g.filterNodes((n) => g.degree(n) === 0).forEach((n) => g.dropNode(n));

  // Empty fallback
  if (g.order === 0) {
    const empty = createCanvas(O.width, O.height);
    const ctx = empty.getContext("2d");
    ctx.fillStyle = "#0f1115"; ctx.fillRect(0, 0, O.width, O.height);
    ctx.fillStyle = "#cbd5e1"; ctx.font = "20px sans-serif";
    ctx.fillText("No data to render.", 50, 80);
    return empty.toBuffer("image/png");
  }

  // 3) Seed positions on a circle with deterministic jitter (break symmetry)
  {
    const N = g.order;
    const R = Math.sqrt(N) * 12;
    const rnd = makeRng(0xC0FFEE);
    let i = 0;
    g.forEachNode((n) => {
      const t = (2 * Math.PI * i++) / N;
      g.setNodeAttribute(n, "x", R * Math.cos(t) + (rnd() - 0.5) * 2);
      g.setNodeAttribute(n, "y", R * Math.sin(t) + (rnd() - 0.5) * 2);
    });
  }

  // 4) ForceAtlas2 layout (type shim for .assign typing)
  type FA2 = typeof forceAtlas2 & {
    assign: (graph: any, opts: { iterations?: number; settings?: Record<string, any> }) => void;
  };
  (forceAtlas2 as FA2).assign(g, {
    iterations: 1200,
    settings: {
      gravity: 0.7,
      scalingRatio: 7,
      barnesHutOptimize: true,
      linLogMode: true,
      slowDown: 2,
    },
  });

  // 5) Community detection — handle multiple export shapes safely
  let communities: Record<string, number> = {};
  const lou: any = louvain;
  try {
    if (typeof lou === "function") {
      communities = lou(g) as Record<string, number>;
    } else if (typeof lou?.detection === "function") {
      communities = lou.detection(g) as Record<string, number>;
    } else if (typeof lou?.assign === "function") {
      lou.assign(g);
      g.forEachNode((n) => {
        communities[n] = Number(g.getNodeAttribute(n, "community") ?? 0);
      });
    } else {
      g.forEachNode((n) => (communities[n] = 0));
    }
  } catch {
    g.forEachNode((n) => (communities[n] = 0));
  }
  g.updateEachNodeAttributes((n, a) => ({ ...a, community: communities[n] ?? 0 }));

  // 6) Recenter coordinates to eliminate “empty middle”
  {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    g.forEachNode((_n, attrs: any) => {
      const x = Number(attrs.x ?? 0), y = Number(attrs.y ?? 0);
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    });
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    g.updateEachNodeAttributes((_n, a: any) => ({
      ...a,
      x: Number(a.x ?? 0) - cx,
      y: Number(a.y ?? 0) - cy,
    }));
  }

  // 7) Compute bounds for scaling
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  g.forEachNode((_n, attrs: any) => {
    const x = Number(attrs.x ?? 0), y = Number(attrs.y ?? 0);
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  });
  const minBox = 5;
  if (maxX - minX < minBox) { const m = (minX + maxX) / 2; minX = m - minBox / 2; maxX = m + minBox / 2; }
  if (maxY - minY < minBox) { const m = (minY + maxY) / 2; minY = m - minBox / 2; maxY = m + minBox / 2; }

  // 8) Prepare canvas
  const W = O.width, H = O.height, P = O.padding;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0f1115"; ctx.fillRect(0, 0, W, H);

  // Edge weight domain
  let eMin = Infinity, eMax = -Infinity;
  g.forEachEdge((_e, attrs: any) => {
    const w = Number(attrs.weight ?? 1);
    if (w < eMin) eMin = w;
    if (w > eMax) eMax = w;
  });
  if (!isFinite(eMin)) { eMin = 1; eMax = 1; }

  // 9) Draw edges (threshold + faint tint toward source community color)
  ctx.lineWidth = 1;
  g.forEachEdge((_id, attrs: any, src: string, dst: string) => {
    const w = Number(attrs.weight ?? 1);

    const sx = scale(Number(g.getNodeAttribute(src, "x") ?? 0), minX, maxX, P, W - P);
    const sy = scale(Number(g.getNodeAttribute(src, "y") ?? 0), minY, maxY, P, H - P);
    const dx = scale(Number(g.getNodeAttribute(dst, "x") ?? 0), minX, maxX, P, W - P);
    const dy = scale(Number(g.getNodeAttribute(dst, "y") ?? 0), minY, maxY, P, H - P);

    const a = scale(w, eMin, eMax, O.edgeMinOpacity, O.edgeMaxOpacity);
    const c = Number(g.getNodeAttribute(src, "community") ?? 0);
    const color = PALETTE[c % PALETTE.length] ?? "#94a3b8";
    const r = parseInt(color.slice(1, 3), 16);
    const gC = parseInt(color.slice(3, 5), 16);
    const b = parseInt(color.slice(5, 7), 16);

    ctx.strokeStyle = `rgba(${r},${gC},${b},${(a * 0.7).toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(dx, dy);
    ctx.stroke();
  });

  // Node weight domain
  let nMin = Infinity, nMax = -Infinity;
  g.forEachNode((n, attrs: any) => {
    const deg = g.degree(n);
    const w = Number(attrs.weight ?? deg);
    if (w < nMin) nMin = w;
    if (w > nMax) nMax = w;
  });
  if (!isFinite(nMin)) { nMin = 1; nMax = 1; }

  // 10) Draw nodes (colored by community)
  g.forEachNode((n, attrs: any) => {
    const x = scale(Number(attrs.x ?? 0), minX, maxX, P, W - P);
    const y = scale(Number(attrs.y ?? 0), minY, maxY, P, H - P);
    const w = Number(attrs.weight ?? g.degree(n));
    const r = Math.max(
      O.nodeMinRadius,
      Math.min(O.nodeMaxRadius, scale(w, nMin, nMax, O.nodeMinRadius, O.nodeMaxRadius)),
    );

    const c = Number(attrs.community ?? 0);
    const fill = PALETTE[c % PALETTE.length] ?? "#e2e8f0";

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.globalAlpha = 0.9;
    ctx.fill();
    ctx.globalAlpha = 1;
  });

  // 11) Labels: every drawn node gets one. Most-mentioned first; each takes the first spot
  // around its node (below, above, right, left, diagonals) that doesn't overlap a placed
  // label, else the spot that overlaps least.
  type Box = { x1: number; y1: number; x2: number; y2: number };
  const placed: Box[] = [];
  const overlap = (a: Box, b: Box) =>
    Math.max(0, Math.min(a.x2, b.x2 + O.minLabelGap) - Math.max(a.x1, b.x1 - O.minLabelGap)) *
    Math.max(0, Math.min(a.y2, b.y2 + O.minLabelGap) - Math.max(a.y1, b.y1 - O.minLabelGap));
  const labelled = g
    .nodes()
    .map((n: string) => ({
      label: ellipsize((g.getNodeAttribute(n, "label") as string) ?? n, O.maxLabelLen),
      w: Number(g.getNodeAttribute(n, "weight") ?? g.degree(n)),
      x: scale(Number(g.getNodeAttribute(n, "x") ?? 0), minX, maxX, P, W - P),
      y: scale(Number(g.getNodeAttribute(n, "y") ?? 0), minY, maxY, P, H - P),
      community: Number(g.getNodeAttribute(n, "community") ?? 0),
    }))
    .sort((a, b) => b.w - a.w);
  for (const L of labelled) {
    const fontPx = Math.round(scale(L.w, nMin, nMax, 12, 15));
    (ctx as any).font = `${fontPx}px sans-serif`;
    (ctx as any).textBaseline = "top";
    const wpx = Math.max(10, (ctx as any).measureText(L.label).width as number);
    const h = fontPx + 3;
    const gap = O.nodeMaxRadius / 2 + 4;
    const spots: Box[] = [
      [L.x - wpx / 2, L.y + gap], [L.x - wpx / 2, L.y - gap - h], [L.x + gap, L.y - h / 2], [L.x - gap - wpx, L.y - h / 2],
      [L.x + gap, L.y + gap / 2], [L.x - gap - wpx, L.y + gap / 2], [L.x + gap, L.y - gap / 2 - h], [L.x - gap - wpx, L.y - gap / 2 - h],
    ].map(([x1, y1]) => {
      // inside the canvas
      const x = Math.min(Math.max(x1, 2), W - wpx - 2);
      const y = Math.min(Math.max(y1, 2), H - h - 2);
      return { x1: x, y1: y, x2: x + wpx, y2: y + h };
    });
    const cost = (b: Box) => placed.reduce((sum, p) => sum + overlap(b, p), 0);
    const box = spots.find((b) => cost(b) === 0) ?? spots.reduce((best, b) => (cost(b) < cost(best) ? b : best));

    const color = PALETTE[L.community % PALETTE.length] ?? "#cbd5e1";
    (ctx as any).textAlign = "left";
    (ctx as any).lineWidth = 3;
    (ctx as any).strokeStyle = "rgba(15,17,21,0.92)";
    (ctx as any).strokeText(L.label, box.x1, box.y1);
    (ctx as any).fillStyle = color;
    (ctx as any).fillText(L.label, box.x1, box.y1);
    placed.push(box);
  }

  return canvas.toBuffer("image/png");
}
