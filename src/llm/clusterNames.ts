// src/llm/clusterNames.ts: short names for the clusters of a topic's network (/graph format:network).
//
// Each cluster is named once: the name is stored under the cluster's members (cluster_names) and
// reused while they stay the same. One Claude call names all of a graph's clusters still unnamed.
import { z } from "zod";
import { pool } from "../db/pg.js";
import { BudgetExceededError, LlmOutputError, LlmUnavailableError, llmEnabled, llmModel, structured } from "./client.js";

export const CLUSTER_PROMPT_VERSION = "cluster-v1";

const NamesSchema = z.object({ names: z.array(z.object({ cluster: z.number().int(), name: z.string() })) });

export const CLUSTER_SYSTEM = `You name the clusters of an entity network in a Discord news bot. Each cluster is a group of entities (people, organizations, places, products, technologies) that the stories about one topic often mention together.

You receive the topic and, for each cluster, its entities (most mentioned first) and a few titles of stories behind its links.

Return JSON with one field, names: one entry per cluster, {cluster: its number, name}. A name is 2 to 5 words saying what ties the cluster together, such as "EV battery supply chain", "Champions League final" or "Rust in the Linux kernel".

Rules:
- Base each name on the entities and titles given; never invent events.
- Do not repeat the topic itself unless it is needed to make sense.
- Plain wording in title case or sentence case; no quotes, no emoji, no trailing period.`;

export type ClusterInput = { key: string; labels: string[]; titles: string[] };

export function clusterUserMessage(topic: string, clusters: ClusterInput[]): string {
  const lines = [`topic: ${topic}`, ""];
  clusters.forEach((c, i) => {
    lines.push(`cluster ${i + 1}`, `entities: ${c.labels.slice(0, 12).join(", ")}`);
    for (const t of c.titles.slice(0, 3)) lines.push(`story: ${t.replace(/\s+/g, " ").trim().slice(0, 160)}`);
    lines.push("");
  });
  return lines.join("\n").trim();
}

/** Without Claude: the cluster's two most-mentioned entities. */
export const fallbackName = (c: ClusterInput) => c.labels.slice(0, 2).join(" · ");

export type ClusterNames = { names: Map<string, string>; written: number; skipped?: "no_key" | "budget" | "bad_output" };
/** Clusters named per Claude call, at most (a network may have more: they take several calls). */
export const NAMES_PER_CALL = 8;

/** Names for these clusters (by key): stored ones, then Claude's for the rest, else the fallback. */
export async function nameClusters(topic: string, clusters: ClusterInput[]): Promise<ClusterNames> {
  const names = new Map<string, string>();
  if (!clusters.length) return { names, written: 0 };
  const { rows } = await pool.query<{ key: string; name: string }>(
    "SELECT key, name FROM cluster_names WHERE topic = $1 AND prompt_version = $2 AND key = ANY($3)",
    [topic, CLUSTER_PROMPT_VERSION, clusters.map((c) => c.key)],
  );
  for (const r of rows) names.set(r.key, r.name);
  const missing = clusters.filter((c) => !names.has(c.key));
  const fill = (skipped?: ClusterNames["skipped"]): ClusterNames => {
    for (const c of missing) if (!names.has(c.key)) names.set(c.key, fallbackName(c));
    return { names, written: 0, skipped };
  };
  if (!missing.length) return { names, written: 0 };
  if (!llmEnabled()) return fill("no_key");
  let written = 0;
  try {
    for (let k = 0; k < missing.length; k += NAMES_PER_CALL) {
      const batch = missing.slice(k, k + NAMES_PER_CALL);
      const { data } = await structured({
        purpose: "cluster_names",
        system: CLUSTER_SYSTEM,
        user: clusterUserMessage(topic, batch),
        schema: NamesSchema,
        maxTokens: 300,
      });
      for (const n of data.names) {
        const c = batch[n.cluster - 1];
        const name = n.name.trim().replace(/[."']+$/g, "").slice(0, 60);
        if (!c || !name || names.has(c.key)) continue;
        names.set(c.key, name);
        written++;
        await pool.query(
          `INSERT INTO cluster_names (key, topic, prompt_version, model, name) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (key, topic, prompt_version) DO NOTHING`,
          [c.key, topic, CLUSTER_PROMPT_VERSION, llmModel(), name],
        );
      }
    }
    return { ...fill(), written };
  } catch (err) {
    if (err instanceof BudgetExceededError) return { ...fill("budget"), written };
    if (err instanceof LlmUnavailableError) return { ...fill("no_key"), written };
    if (err instanceof LlmOutputError) return { ...fill("bad_output"), written };
    throw err;
  }
}
