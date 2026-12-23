import fs from "node:fs";
import yaml from "js-yaml";
import { z } from "zod";
import { env } from "./env.js";

export const SOURCE_KEYS = ["hn", "gnews", "github", "lobsters", "devto", "rss"] as const;
export type SourceKey = (typeof SOURCE_KEYS)[number];

const TYPE_KEYS = ["tech", "news", "gaming", "science", "other"] as const;
const typeSources = z.array(z.enum(SOURCE_KEYS)).min(1);

export const SourcesConfigSchema = z
  .object({
    enabled: z.array(z.enum(SOURCE_KEYS)).min(1),
    /** Sources queried per topic type; every type needs at least one enabled source. */
    types: z.object(
      Object.fromEntries(TYPE_KEYS.map((t) => [t, typeSources])) as Record<(typeof TYPE_KEYS)[number], typeof typeSources>,
    ),
    rss: z
      .object({
        feeds: z
          .array(
            z.object({
              name: z.string().min(1),
              url: z.url({ protocol: /^https?$/ }),
              /** The topic types this feed is read for (default: tech, the original blogs). */
              types: z.array(z.enum(TYPE_KEYS)).min(1).default(["tech"]),
              /** The feed's language (ISO 639-1); for any but English, Claude is asked for English. */
              lang: z.string().regex(/^[a-z]{2}$/).default("en"),
            }),
          )
          .default([]),
      })
      .default({ feeds: [] }),
    weights: z.object({
      recency: z.number().min(0),
      engagement: z.number().min(0),
      crossSource: z.number().min(0),
    }),
  })
  .superRefine((c, ctx) => {
    for (const t of TYPE_KEYS) {
      if (!c.types[t].some((s) => c.enabled.includes(s))) {
        ctx.addIssue({ code: "custom", path: ["types", t], message: `no enabled source for ${t} topics` });
      }
    }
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
