// src/workers/graphWorker.ts
import { buildTopicGraph } from "../core/graph.js";
import { makeWorker } from "../queue/client.js";
import { JOBS, type GraphJob } from "../queue/jobs.js";
import { log } from "../util/logger.js";

/**
 * Rebuild one topic's graph from item_entities. Builds are idempotent and serialized by
 * an advisory lock, so one worker is enough; requests are coalesced by the enqueue policy.
 */
export function startGraphWorker() {
  return makeWorker<GraphJob>(JOBS.BUILD_GRAPH, async ({ data }) => {
    const topic = String(data.topic ?? "").trim();
    if (!topic) {
      log.warn({ data }, "graph:skip:empty_topic");
      return;
    }
    const started = Date.now();
    const result = await buildTopicGraph(topic);
    log.info({ ...result, ms: Date.now() - started }, "graph:build:done");
    return result;
  });
}
