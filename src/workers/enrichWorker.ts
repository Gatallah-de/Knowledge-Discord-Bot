// src/workers/enrichWorker.ts
import { makeWorker, getQueue } from "../queue/client.js";
import { JOBS, jobKey, type EnrichJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";
import { pool } from "../db/pg.js";

import { extractEntities, mergeEntities } from "../core/entities.js";
import { canonicalizeUrl } from "../util/canonical.js";
import { sha1Hex } from "../util/hashing.js";
import { rescoreItemById } from "../core/scoring.js";

const graphQ = () => getQueue(JOBS.BUILD_GRAPH);

/**
 * ENRICH worker (idempotent)
 * - Load item
 * - Compute canonical_url + canonical_hash
 * - Detect duplicate_of (first primary wins)
 * - Extract/merge entities; filter low-signal tokens; expand topics
 * - Update row (no upsert → avoids NOT NULL issues)
 * - Rescore item
 * - Enqueue BUILD_GRAPH for touched topics (idempotent)
 */

const MAX_ENTITIES = 50;
const MAX_TOPICS = 24;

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

export function startEnrichWorker() {
  return makeWorker<EnrichJob>(JOBS.ENRICH, async ({ data }) => {
  const { itemId } = data;

  try {
    log.debug({ itemId }, "enrich:start");

    // 1) Load minimal fields
    const res = await pool.query<{
      id: string;
      url: string;
      title: string | null;
      summary: string | null;
      topics: string[] | null;
      entities: any[] | null;
    }>(
      `
      SELECT id, url, title, summary, topics, entities
      FROM items
      WHERE id = $1
      LIMIT 1
      `,
      [itemId],
    );
    if (res.rowCount === 0) {
      log.warn({ itemId }, "enrich:no_item_found");
      return;
    }
    const item = res.rows[0];

    // 2) Canonicalization + duplicate detection
    const canonical_url = canonicalizeUrl(String(item.url ?? ""));
    const canonical_hash = canonical_url ? sha1Hex(canonical_url) : null;

    let duplicate_of: string | null = null;
    if (canonical_hash) {
      const { rows } = await pool.query<{ id: string }>(
        `
        SELECT id
        FROM items
        WHERE canonical_hash = $1
          AND duplicate_of IS NULL
        ORDER BY id ASC
        LIMIT 1
        `,
        [canonical_hash],
      );
      const primaryId = rows[0]?.id ?? null;
      if (primaryId && primaryId !== item.id) duplicate_of = primaryId;
    }

    // 3) Entities (title + summary) → merge → filter → dedupe → cap
    const title = typeof item.title === "string" ? item.title : "";
    const summary = typeof item.summary === "string" ? item.summary : "";

    const entsTitle = title ? extractEntities(title) : [];
    const entsSummary = summary ? extractEntities(summary) : [];
    const merged = mergeEntities(entsTitle, entsSummary) ?? [];

    const seen = new Set<string>();
    const entities: Array<{ text: string; type: string }> = [];
    for (const e of merged) {
      const raw = String(e?.text ?? "").trim();
      if (!raw) continue;
      if (!strongEntity(raw)) continue;

      const type = (String(e?.type ?? "").trim() || "TERM").toUpperCase();
      const key = `${raw.toLowerCase()}|${type}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entities.push({ text: raw, type });
      if (entities.length >= MAX_ENTITIES) break;
    }

    // 4) Topics: keep existing (lowercased) + entity texts (lowercased)
    const topicSet = new Set<string>();
    for (const t of item.topics ?? []) {
      const s = String(t ?? "").trim().toLowerCase();
      if (s) topicSet.add(s);
    }
    for (const e of entities) {
      const s = e.text.trim().toLowerCase();
      if (!s) continue;
      topicSet.add(s);
      if (topicSet.size >= MAX_TOPICS) break;
    }
    const topics = Array.from(topicSet.values());

    // 5) Update enriched fields (no upsert)
    await pool.query(
      `
      UPDATE items SET
        canonical_url  = $2,
        canonical_hash = $3,
        duplicate_of   = $4,
        entities       = $5::jsonb,
        topics         = $6,
        updated_at     = now()
      WHERE id = $1
      `,
      [
        item.id,
        canonical_url || null,
        canonical_hash || null,
        duplicate_of,
        JSON.stringify(entities),
        topics,
      ],
    );

    // 6) Rescore
    await rescoreItemById(item.id);

    // 7) Enqueue BUILD_GRAPH for touched topics
    if (topics.length) {
      const uniq = new Set(topics);
      await Promise.all(
        Array.from(uniq).map((t) =>
          graphQ().add(
            JOBS.BUILD_GRAPH,
            { topic: t, limit: 100 as number },
            { jobId: jobKey("graph", t), removeOnComplete: 200, removeOnFail: 200 },
          ),
        ),
      );
    }

    log.info(
      {
        itemId,
        canonical_url: canonical_url || null,
        canonical_hash: canonical_hash || null,
        duplicate_of,
        entities: entities.length,
        topics: topics.length,
        kicked_graph_for: topics,
      },
      "enrich:done",
    );
  } catch (err: any) {
    log.error({ itemId, err: err?.message, stack: err?.stack }, "enrich:error");
    throw err; // let BullMQ retry, then record it in failed_jobs
  }
});
}
