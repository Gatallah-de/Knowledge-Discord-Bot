import fs from "node:fs";
import yaml from "js-yaml";
import { z } from "zod";
import { env } from "./env.js";

export const SOURCE_KEYS = ["hn", "gnews", "github", "lobsters", "devto", "rss"] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];

export const SourcesConfigSchema = z.object({
  enabled: z.array(z.enum(SOURCE_KEYS)).min(1),
  rss: z
    .object({
      feeds: z.array(z.object({ name: z.string().min(1), url: z.url({ protocol: /^https?$/ }) })).default([]),
    })
    .default({ feeds: [] }),
  weights: z.object({
    recency: z.number().min(0),
    engagement: z.number().min(0),
    crossSource: z.number().min(0),
  }),
});

export type SourcesConfig = z.infer<typeof SourcesConfigSchema>;

export function parseSourcesConfig(text: string): SourcesConfig {
  const parsed = SourcesConfigSchema.safeParse(yaml.load(text));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid sources.yml:\n${issues}`);
  }
  return parsed.data;
}

// Resolve next to this module so it works from src/ (tsx) and dist/ (node) regardless of cwd.
const sourcesPath = new URL("./sources.yml", import.meta.url);

export const sourcesConfig = parseSourcesConfig(fs.readFileSync(sourcesPath, "utf8"));

export { env };

/** Sources used when a command or schedule doesn't name any: DEFAULT_SOURCES, else all enabled. */
export function defaultSources(): string[] {
  const list = env.DEFAULT_SOURCES.length ? env.DEFAULT_SOURCES : sourcesConfig.enabled;
  return list.map((s) => s.toLowerCase());
}
