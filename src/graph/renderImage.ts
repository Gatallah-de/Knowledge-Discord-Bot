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
  labelTopK?: number;
  maxLabelLen?: number;
  keepIsolatedTopK?: number;   // keep this many isolated nodes by weight
  minLabelGap?: number;        // px between label bboxes
  edgeWeightMin?: number;      // drop edges below this weight when drawing
  perCommunityLabelK?: number; // top labels per community (overrides labelTopK if set)
};

const dflt: Required<RenderOpts> = {
  width: 1280,
  height: 720,
  padding: 56,
  nodeMinRadius: 5,
  nodeMaxRadius: 20,
  edgeMinOpacity: 0.10,
  edgeMaxOpacity: 0.30,
  labelTopK: 16,
  maxLabelLen: 28,
  keepIsolatedTopK: 4,
  minLabelGap: 12,
  edgeWeightMin: 2,            // slightly stricter default
  perCommunityLabelK: 6,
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

  // 2) Prune isolated nodes except top-K by weight
  const isolated = g.filterNodes((n) => g.degree(n) === 0);
  if (isolated.length > 0) {
    const keep = isolated
      .map((n) => ({ n, w: Number(g.getNodeAttribute(n, "weight") ?? 1) }))
      .sort((a, b) => b.w - a.w)
      .slice(0, Math.max(0, O.keepIsolatedTopK))
      .map((x) => x.n);
    for (const n of isolated) {
      if (!keep.includes(n)) g.dropNode(n);
    }
  }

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
    if (w < (O.edgeWeightMin ?? 1)) return;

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

  // 11) Labels: top per community, avoid overlap, adaptive size
  type Cand = { id: string; label: string; w: number; x: number; y: number; community: number };
  const candidates: Cand[] = g.nodes().map((n: string) => {
    const w = Number(g.getNodeAttribute(n, "weight") ?? g.degree(n));
    const label: string = (g.getNodeAttribute(n, "label") as string) ?? n;
    const x = scale(Number(g.getNodeAttribute(n, "x") ?? 0), minX, maxX, P, W - P);
    const y = scale(Number(g.getNodeAttribute(n, "y") ?? 0), minY, maxY, P, H - P);
    const c = Number(g.getNodeAttribute(n, "community") ?? 0);
    return { id: n, label: ellipsize(label, O.maxLabelLen), w, x, y, community: c };
  });

  const byC = new Map<number, Cand[]>();
  for (const c of candidates) {
    const arr = byC.get(c.community) ?? [];
    arr.push(c);
    byC.set(c.community, arr);
  }
  const wanted: Cand[] = [];
  for (const [, arr] of byC.entries()) {
    arr.sort((a, b) => b.w - a.w);
    wanted.push(...arr.slice(0, O.perCommunityLabelK));
  }
  if (wanted.length > O.labelTopK) wanted.splice(O.labelTopK);

  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const approxWidth = (s: string) => Math.max(10, s.length * 7); // ~7 px/char

  for (const L of wanted.sort((a, b) => b.w - a.w)) {
    const fontPx = Math.round(scale(L.w, nMin, nMax, 12, 15));
    (ctx as any).font = `${fontPx}px sans-serif`;
    (ctx as any).textAlign = "center";
    (ctx as any).textBaseline = "top";

    const wpx = approxWidth(L.label);
    const x = L.x;
    const y = L.y + 10;
    const box = { x1: x - wpx / 2, y1: y, x2: x + wpx / 2, y2: y + fontPx + 3 };

    const overlaps = placed.some((b) => !(
      box.x2 < b.x1 - O.minLabelGap ||
      box.x1 > b.x2 + O.minLabelGap ||
      box.y2 < b.y1 - O.minLabelGap ||
      box.y1 > b.y2 + O.minLabelGap
    ));
    if (overlaps) continue;

    const color = PALETTE[L.community % PALETTE.length] ?? "#cbd5e1";
    (ctx as any).lineWidth = 3;
    (ctx as any).strokeStyle = "rgba(15,17,21,0.92)";
    (ctx as any).strokeText(L.label, x, y);
    (ctx as any).fillStyle = color;
    (ctx as any).fillText(L.label, x, y);

    placed.push(box);
  }

  return canvas.toBuffer("image/png");
}
