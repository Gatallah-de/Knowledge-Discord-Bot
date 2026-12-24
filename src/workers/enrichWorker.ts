// src/workers/enrichWorker.ts
import { lowValueReason } from "../core/lowValue.js";
import { makeWorker } from "../queue/client.js";
import { JOBS, type EnrichJob } from "../queue/jobs.js";
import { enqueueGraph } from "../queue/enqueue.js";
import { log } from "../util/logger.js";
import { pool } from "../db/pg.js";
import { contentHash, topicsOf } from "../db/items.js";
import { analyzeContent } from "../llm/analyze.js";
import { embedOne, toVector } from "../embed/embedder.js";
import { scoreItemTopics } from "../embed/relevance.js";

import { extractEntities, mergeEntities, type Entity } from "../core/entities.js";
import { canonicalizeUrl } from "../util/canonical.js";
import { sha1Hex } from "../util/hashing.js";
import { rescoreItemById } from "../core/scoring.js";
import { markForRelink, setItemEntities } from "../core/graph.js";
import { learnAliases } from "../core/entityNames.js";

/**
 * ENRICH worker (idempotent)
 * - Skips items whose content was already enriched (enriched_hash = content_hash)
 * - Computes canonical_url + canonical_hash and detects duplicates
 * - Extracts entities from title + summary
 * - Rescores, then queues a graph rebuild for the item's topics
 */

const MAX_ENTITIES = 50;

// very small stoplist to keep junk out without being too aggressive
const STOP = new Set([
  "a","an","and","are","as","at","be","but","by","for","from","has","have","had","he","her","hers",
  "his","i","in","is","it","its","it’s","of","on","or","our","she","so","that","the","their","them",
  "they","this","those","to","was","were","will","with","would","could","should","you","your","we",
  "if","than","then","there","here","over","under","into","up","down","out","about","after","before",
  "not","no","yes","do","does","did","can","may","might","must","just","more","most","less","least",
  "new","latest","best","top","vs","via","why","how","when","what","which","who","whom","whose",
  "using","use","used","replace","replacement","consider","discussion","help","need","want",
]);

function strongEntity(text: string): boolean {
  const t = text.trim();
  if (t.length < 3) return false;
  if (STOP.has(t.toLowerCase())) return false;
  // allow ProperCase words, ALLCAPS acronyms, and phrases with spaces/+/-
  if (/[A-Z][a-z0-9]+/.test(t)) return true;
  if (/^[A-Z0-9]{2,}$/.test(t)) return true;
  if (/[ +-]/.test(t)) return true;
  // otherwise accept if it isn't purely common filler
  return !/^(would|consider|replacement|question|help|guide|tips)$/i.test(t);
}

export function itemEntities(title: string | null, summary: string | null): Entity[] {
  const merged = mergeEntities(title ? extractEntities(title) : [], summary ? extractEntities(summary) : []);
  const seen = new Set<string>();
  const out: Entity[] = [];
  for (const e of merged) {
    const text = String(e?.text ?? "").trim();
    if (!text || !strongEntity(text)) continue;
    const type = (String(e?.type ?? "").trim() || "TERM").toUpperCase();
    const key = `${text.toLowerCase()}|${type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, type });
    if (out.length >= MAX_ENTITIES) break;
  }
  return out;
}

export type EnrichResult = {
  itemId: string;
  skipped?: "missing" | "unchanged";
  duplicate_of?: string | null;
  entities?: number;
  analysis?: "llm" | "heuristic" | "filtered";
};

/** The primary item (not itself a duplicate) holding this canonical hash, other than self. */
async function findPrimary(canonicalHash: string, selfId: string): Promise<string | null> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM items WHERE canonical_hash = $1 AND duplicate_of IS NULL AND id <> $2 LIMIT 1`,
    [canonicalHash, selfId],
  );
  return rows[0]?.id ?? null;
}

/** Who published the item, for Claude: Google News names it in author, feeds in raw.feed. */
function publisherOf(item: { source: string; author: string | null; raw: unknown }): string | null {
  if (item.source === "gnews") return item.author;
  const feed = (item.raw as { feed?: unknown } | null)?.feed;
  return typeof feed === "string" ? feed : null;
}

export async function enrichItem(itemId: string): Promise<EnrichResult> {
  const res = await pool.query<{
    id: string;
    source: string;
    url: string;
    title: string | null;
    author: string | null;
    summary: string | null;
    content_hash: string | null;
    enriched_hash: string | null;
    complete: boolean;
    lang: string | null;
    raw: unknown;
  }>(
    `SELECT id, source, url, title, author, summary, content_hash, enriched_hash, raw->>'lang' AS lang, raw,
            analysis_source IS NOT NULL AND embedding IS NOT NULL AS complete
     FROM items WHERE id = $1`,
    [itemId],
  );
  const item = res.rows[0];
  if (!item) {
    log.warn({ itemId }, "enrich:no_item_found");
    return { itemId, skipped: "missing" };
  }
  // Unchanged content is skipped, unless it predates analysis and embeddings (enriched before M3).
  if (item.content_hash && item.enriched_hash === item.content_hash && item.complete) {
    return { itemId, skipped: "unchanged" };
  }

  // Canonicalization + duplicate detection
  const canonical_url = canonicalizeUrl(String(item.url ?? ""));
  const canonical_hash = canonical_url ? sha1Hex(canonical_url) : null;

  // Low-value items (betting, press releases) aren't analyzed: no Claude call, no entities, and
  // the relevance rule keeps them out of every digest. Others: Claude when available (cached
  // per content), otherwise the heuristic extractor.
  const lowValue = lowValueReason(item);
  const hash = item.content_hash ?? contentHash({ title: item.title ?? "", summary: item.summary, url: item.url });
  const outcome = lowValue ? null : await analyzeContent(hash, { ...item, publisher: publisherOf(item) });
  const llm = !outcome || outcome.status === "skipped" ? null : outcome.analysis;
  if (outcome?.status === "skipped" && outcome.reason !== "no_key") {
    log.warn({ itemId, reason: outcome.reason }, "enrich:llm_skipped");
  }
  const entities = lowValue ? [] : llm ? llm.entities : itemEntities(item.title, item.summary);
  const analysisSource = lowValue ? "filtered" : llm ? "llm" : "heuristic";

  // Two copies of a story enriched at the same time can both find no primary; the unique
  // index on primaries rejects the second, and a fresh lookup then finds the first.
  let duplicate_of: string | null = null;
  for (let attempt = 1; ; attempt++) {
    duplicate_of = canonical_hash ? await findPrimary(canonical_hash, item.id) : null;
    try {
      await pool.query(
        `UPDATE items SET
           canonical_url  = $2,
           canonical_hash = $3,
           duplicate_of   = $4,
           entities       = $5::jsonb,
           enriched_hash  = $6,
           ai_summary     = $7,
           technologies   = $8,
           analysis_source = $9,
           updated_at     = now()
         WHERE id = $1`,
        [
          item.id,
          canonical_url || null,
          canonical_hash || null,
          duplicate_of,
          JSON.stringify(entities),
          item.content_hash,
          llm?.summary ?? null,
          llm?.technologies ?? null,
          analysisSource,
        ],
      );
      break;
    } catch (err) {
      if (attempt >= 3 || (err as { code?: string }).code !== "23505") throw err;
    }
  }

  // Aliases Claude named (AfD for Alternative for Germany) merge those names into one node;
  // items already linked under a name that just became an alias are linked again by maintenance.
  if (llm) await markForRelink(await learnAliases(llm.entities));
  await setItemEntities(item.id, entities, item);

  // Embedding (local model) for topic relevance, clustering and /ask. Not fatal if it fails.
  try {
    const text = [item.title, llm?.summary ?? item.summary].filter(Boolean).join(". ");
    await pool.query("UPDATE items SET embedding = $2::vector WHERE id = $1", [item.id, toVector(await embedOne(text))]);
  } catch (err) {
    log.warn({ itemId, err }, "enrich:embedding_failed");
  }
  await scoreItemTopics(item.id);

  if (duplicate_of) {
    // If this item was a primary until now, its duplicates follow it to the new primary.
    await pool.query("UPDATE items SET duplicate_of = $2 WHERE duplicate_of = $1", [item.id, duplicate_of]);
  }

  await rescoreItemById(item.id);

  // Rebuild the graph for the topics this item was found for.
  for (const t of await topicsOf(item.id)) await enqueueGraph(t, { limit: 100 });

  log.info({ itemId, canonical_hash, duplicate_of, entities: entities.length, lowValue }, "enrich:done");
  return { itemId, duplicate_of, entities: entities.length, analysis: analysisSource };
}

export function startEnrichWorker() {
  return makeWorker<EnrichJob>(JOBS.ENRICH, async ({ data }) => {
    try {
      return await enrichItem(data.itemId);
    } catch (err) {
      log.error({ itemId: data.itemId, err }, "enrich:error");
      throw err; // let BullMQ retry, then record it in failed_jobs
    }
  });
}
