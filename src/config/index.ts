import fs from "node:fs";
import yaml from "js-yaml";
import { z } from "zod";
import { env } from "./env.js";

const SourcesSchema = z.object({
  enabled: z.array(z.string()),
  weights: z.object({
    recency: z.number(),
    engagement: z.number(),
    crossSource: z.number(),
  }),
});

// Resolve next to this module so it works from src/ (tsx) and dist/ (node) regardless of cwd.
const sourcesPath = new URL("./sources.yml", import.meta.url);
const file = fs.readFileSync(sourcesPath, "utf8");
const parsed = yaml.load(file);

export const sourcesConfig = SourcesSchema.parse(parsed);

export { env };
