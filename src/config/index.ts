import fs from "node:fs";
import path from "node:path";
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

const sourcesPath = path.resolve("src/config/sources.yml");
const file = fs.readFileSync(sourcesPath, "utf8");
const parsed = yaml.load(file);

export const sourcesConfig = SourcesSchema.parse(parsed);

export { env };
