export const CFG = {
  defaultSources: (process.env.DEFAULT_SOURCES ?? "gnews,hn,github,reddit")
    .split(",").map(s => s.trim()).filter(Boolean),
  defaultWindow: process.env.DEFAULT_WINDOW ?? "24h",
  maxSourcesPerCmd: Number(process.env.MAX_SOURCES_PER_CMD ?? 5),
  graph: {
    maxItems: Number(process.env.GRAPH_MAX_ITEMS ?? 500),
    maxDegree: Number(process.env.GRAPH_MAX_DEGREE ?? 50),
  },
  retentionDays: Number(process.env.RETENTION_DAYS ?? 90),
} as const;
