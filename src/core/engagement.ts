// src/core/engagement.ts
// Per-source engagement metric: which field to read, the value that counts as "maxed out"
// for scoring, and how to display it.
type EngagementSpec = { label: string; metric?: string; cap?: number; format?: (n: number) => string };

const SPECS: Record<string, EngagementSpec> = {
  hn: { label: "HN", metric: "score", cap: 500, format: (n) => `${n} pts` },
  github: { label: "GitHub", metric: "stars", cap: 2000, format: (n) => `${n}★` },
  lobsters: { label: "Lobsters", metric: "score", cap: 100, format: (n) => `${n} pts` },
  devto: { label: "DEV", metric: "reactions", cap: 300, format: (n) => `${n} ♥` },
  gnews: { label: "Google News" },
  rss: { label: "RSS" },
};

function metricValue(source: string | null | undefined, engagement: unknown): number | null {
  const spec = SPECS[(source ?? "").toLowerCase()];
  if (!spec?.metric || !engagement || typeof engagement !== "object") return null;
  const v = Number((engagement as Record<string, unknown>)[spec.metric]);
  return Number.isFinite(v) ? v : null;
}

/** Engagement mapped to [0, 1]; 0 for sources without engagement data. */
export function engagementFactor(source: string | null | undefined, engagement: unknown): number {
  const v = metricValue(source, engagement);
  const cap = SPECS[(source ?? "").toLowerCase()]?.cap;
  return v == null || !cap ? 0 : Math.min(1, Math.max(0, v) / cap);
}

export function engagementLabel(source: string | null | undefined, engagement: unknown): string | null {
  const v = metricValue(source, engagement);
  const fmt = SPECS[(source ?? "").toLowerCase()]?.format;
  return v == null || !fmt ? null : fmt(v);
}

export function sourceLabel(source: string | null | undefined): string {
  return SPECS[(source ?? "").toLowerCase()]?.label ?? "Web";
}
