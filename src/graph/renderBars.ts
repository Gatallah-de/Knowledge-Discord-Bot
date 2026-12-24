// src/graph/renderBars.ts: the /graph chart, a ranked bar chart of a topic's top entities.
import { createCanvas } from "canvas";
import { CATEGORIES, CATEGORY_LABELS, changeLabel, type Category, type EntityCount } from "../core/entityStats.js";

/** One color per category, shared by every view (the chart, the network). */
export const CATEGORY_COLORS: Record<Category, string> = {
  person: "#f472b6",
  organization: "#60a5fa",
  place: "#34d399",
  product: "#f59e0b",
  other: "#a78bfa",
};

const BG = "#0f1115";
const TEXT = "#e5e7eb";
const MUTED = "#94a3b8";
const UP = "#4ade80";
const DOWN = "#f87171";

function ellipsize(ctx: { measureText(s: string): { width: number } }, s: string, max: number): string {
  if (ctx.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && ctx.measureText(t + "…").width > max) t = t.slice(0, -1);
  return t.trimEnd() + "…";
}

export type BarsOpts = { title: string; subtitle: string; width?: number };

/** Bars sized by stories mentioning each entity now, colored by category, with the change label. */
export function renderBarsPNG(rows: EntityCount[], o: BarsOpts): Buffer {
  const W = o.width ?? 1000;
  const top = 92;
  const rowH = 42;
  const legendH = 56;
  const H = top + Math.max(1, rows.length) * rowH + legendH;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = TEXT;
  ctx.font = "bold 22px sans-serif";
  ctx.fillText(o.title, 28, 40);
  ctx.fillStyle = MUTED;
  ctx.font = "14px sans-serif";
  ctx.fillText(o.subtitle, 28, 66);

  const labelW = 250;
  const x0 = 28 + labelW + 12;
  const valueW = 120;
  const barMax = W - x0 - valueW - 28;
  const max = Math.max(1, ...rows.map((r) => r.current));

  rows.forEach((r, i) => {
    const y = top + i * rowH;
    const mid = y + rowH / 2;
    ctx.font = "15px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = MUTED;
    ctx.textAlign = "right";
    ctx.fillText(`${i + 1}.`, 52, mid);
    ctx.fillStyle = TEXT;
    ctx.textAlign = "left";
    ctx.fillText(ellipsize(ctx, r.label, labelW - 36), 62, mid);

    const w = Math.max(4, (r.current / max) * barMax);
    ctx.fillStyle = CATEGORY_COLORS[r.category];
    ctx.fillRect(x0, y + 9, w, rowH - 18);

    ctx.fillStyle = TEXT;
    ctx.font = "bold 15px sans-serif";
    const value = String(r.current);
    ctx.fillText(value, x0 + w + 10, mid);
    const valueWidth = ctx.measureText(value).width;
    const change = changeLabel(r);
    ctx.font = "14px sans-serif";
    ctx.fillStyle = change.startsWith("↑") || change === "new" ? UP : change.startsWith("↓") ? DOWN : MUTED;
    ctx.fillText(change, x0 + w + 10 + valueWidth + 8, mid);
  });

  // Legend: the categories present first, then the rest dimmed.
  const present = new Set(rows.map((r) => r.category));
  let lx = 28;
  const ly = H - legendH / 2;
  ctx.font = "13px sans-serif";
  ctx.textBaseline = "middle";
  for (const c of CATEGORIES) {
    ctx.globalAlpha = present.has(c) ? 1 : 0.35;
    ctx.fillStyle = CATEGORY_COLORS[c];
    ctx.fillRect(lx, ly - 6, 12, 12);
    ctx.fillStyle = TEXT;
    ctx.textAlign = "left";
    ctx.fillText(CATEGORY_LABELS[c], lx + 18, ly);
    lx += 18 + ctx.measureText(CATEGORY_LABELS[c]).width + 24;
  }
  ctx.globalAlpha = 1;
  return canvas.toBuffer("image/png");
}
