// src/graph/renderImage.ts
import { createCanvas } from "canvas";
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
  minLabelGap?: number;        // px between label bboxes
  /** Groups to name on the image, at the center of their members. */
  clusters?: Array<{ name: string; members: string[] }>;
  /** Color key drawn in the top-left corner. */
  legend?: Array<{ label: string; color: string }>;
};

const dflt: Required<RenderOpts> = {
  width: 1280,
  height: 720,
  padding: 56,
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
    g.addNode(n.id, { label: n.label ?? n.id, weight: n.weight ?? 1, color: n.color ?? DEFAULT_NODE });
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
  const TOP = P + (O.legend.length ? 28 : 0); // room for the legend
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

  // 10) Draw edges, neutral, stronger links more opaque
  ctx.lineWidth = 1;
  g.forEachEdge((_id, attrs: any, src: string, dst: string) => {
    const w = Number(attrs.weight ?? 1);

    const sx = scale(Number(g.getNodeAttribute(src, "x") ?? 0), minX, maxX, P, W - P);
    const sy = scale(Number(g.getNodeAttribute(src, "y") ?? 0), minY, maxY, TOP, H - P);
    const dx = scale(Number(g.getNodeAttribute(dst, "x") ?? 0), minX, maxX, P, W - P);
    const dy = scale(Number(g.getNodeAttribute(dst, "y") ?? 0), minY, maxY, TOP, H - P);

    const a = scale(w, eMin, eMax, O.edgeMinOpacity, O.edgeMaxOpacity);
    ctx.strokeStyle = `rgba(148,163,184,${a.toFixed(3)})`;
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

  // 11) Draw nodes, colored by entity type
  g.forEachNode((n, attrs: any) => {
    const x = scale(Number(attrs.x ?? 0), minX, maxX, P, W - P);
    const y = scale(Number(attrs.y ?? 0), minY, maxY, TOP, H - P);
    const w = Number(attrs.weight ?? g.degree(n));
    const r = Math.max(
      O.nodeMinRadius,
      Math.min(O.nodeMaxRadius, scale(w, nMin, nMax, O.nodeMinRadius, O.nodeMaxRadius)),
    );

    const fill = String(attrs.color ?? DEFAULT_NODE);

    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.globalAlpha = 0.9;
    ctx.fill();
    ctx.globalAlpha = 1;
  });

  // 12) Labels: every drawn node gets one. Most-mentioned first; each takes the first spot
  // around its node (below, above, right, left, diagonals) that doesn't overlap a placed
  // label, else the spot that overlaps least.
  type Box = { x1: number; y1: number; x2: number; y2: number };
  const placed: Box[] = [];

  // Cluster names first, just above the cluster (below it when there's no room), so node
  // labels keep clear of them.
  for (const c of O.clusters) {
    const pts = c.members.filter((m) => g.hasNode(m)).map((m) => [
      scale(Number(g.getNodeAttribute(m, "x") ?? 0), minX, maxX, P, W - P),
      scale(Number(g.getNodeAttribute(m, "y") ?? 0), minY, maxY, TOP, H - P),
    ]);
    if (pts.length < 2) continue;
    (ctx as any).font = "italic 15px sans-serif";
    (ctx as any).textBaseline = "top";
    (ctx as any).textAlign = "left";
    const name = ellipsize(c.name, 48);
    const wpx = (ctx as any).measureText(name).width as number;
    const h = 18;
    const cx = (Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2;
    const top = Math.min(...pts.map((p) => p[1])) - O.nodeMaxRadius - h - 8;
    const y = top >= TOP - 20 ? top : Math.max(...pts.map((p) => p[1])) + O.nodeMaxRadius + 22;
    const x = Math.min(Math.max(cx - wpx / 2, 4), W - wpx - 4);
    const box = { x1: x, y1: Math.min(Math.max(y, 2), H - h - 2), x2: x + wpx, y2: Math.min(Math.max(y, 2), H - h - 2) + h };
    (ctx as any).lineWidth = 3;
    (ctx as any).strokeStyle = "rgba(15,17,21,0.92)";
    (ctx as any).strokeText(name, box.x1, box.y1);
    (ctx as any).fillStyle = "rgba(226,232,240,0.62)";
    (ctx as any).fillText(name, box.x1, box.y1);
    placed.push(box);
  }
  const overlap = (a: Box, b: Box) =>
    Math.max(0, Math.min(a.x2, b.x2 + O.minLabelGap) - Math.max(a.x1, b.x1 - O.minLabelGap)) *
    Math.max(0, Math.min(a.y2, b.y2 + O.minLabelGap) - Math.max(a.y1, b.y1 - O.minLabelGap));
  const labelled = g
    .nodes()
    .map((n: string) => ({
      label: ellipsize((g.getNodeAttribute(n, "label") as string) ?? n, O.maxLabelLen),
      w: Number(g.getNodeAttribute(n, "weight") ?? g.degree(n)),
      x: scale(Number(g.getNodeAttribute(n, "x") ?? 0), minX, maxX, P, W - P),
      y: scale(Number(g.getNodeAttribute(n, "y") ?? 0), minY, maxY, TOP, H - P),
      color: String(g.getNodeAttribute(n, "color") ?? DEFAULT_NODE),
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

    const color = L.color;
    (ctx as any).textAlign = "left";
    (ctx as any).lineWidth = 3;
    (ctx as any).strokeStyle = "rgba(15,17,21,0.92)";
    (ctx as any).strokeText(L.label, box.x1, box.y1);
    (ctx as any).fillStyle = color;
    (ctx as any).fillText(L.label, box.x1, box.y1);
    placed.push(box);
  }

  // 13) Legend
  if (O.legend.length) {
    (ctx as any).font = "13px sans-serif";
    (ctx as any).textAlign = "left";
    (ctx as any).textBaseline = "middle";
    let x = 14;
    for (const l of O.legend) {
      ctx.fillStyle = "rgba(15,17,21,0.85)";
      const w = ((ctx as any).measureText(l.label).width as number) + 22;
      ctx.fillRect(x - 4, 6, w + 4, 22);
      ctx.beginPath(); ctx.arc(x + 6, 17, 6, 0, Math.PI * 2); ctx.fillStyle = l.color; ctx.fill();
      (ctx as any).fillStyle = "#cbd5e1";
      (ctx as any).fillText(l.label, x + 17, 17);
      x += w + 10;
    }
  }

  return canvas.toBuffer("image/png");
}
