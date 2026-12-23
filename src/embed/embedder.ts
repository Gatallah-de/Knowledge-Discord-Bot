// src/embed/embedder.ts: sentence embeddings, computed locally (no API, no cost).
//
// Model: all-MiniLM-L6-v2 (384 dimensions, 8-bit quantized, ~23 MB) via transformers.js on
// onnxruntime. The Docker image ships the model, so it never downloads at runtime.
// Tests use hashingEmbedder(): deterministic bag-of-words vectors, no model.
import { createHash } from "node:crypto";
import { env } from "../config/env.js";

export const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";
export const EMBED_DIM = 384;

export interface Embedder {
  readonly name: string;
  /** False for the test stand-in: its similarities carry no meaning. */
  readonly semantic: boolean;
  /** Unit-length vectors, one per text. */
  embed(texts: string[]): Promise<number[][]>;
}

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

function localEmbedder(): Embedder {
  let extractor: Promise<Extractor> | undefined;
  const load = async (): Promise<Extractor> => {
    const t = await import("@huggingface/transformers");
    if (env.EMBED_CACHE_DIR) t.env.cacheDir = env.EMBED_CACHE_DIR;
    t.env.allowRemoteModels = env.EMBED_ALLOW_DOWNLOAD;
    return (await t.pipeline("feature-extraction", EMBED_MODEL, { dtype: "q8" })) as unknown as Extractor;
  };
  return {
    name: EMBED_MODEL,
    semantic: true,
    async embed(texts) {
      if (!texts.length) return [];
      extractor ??= load().catch((err) => {
        extractor = undefined; // retry on the next call
        throw err;
      });
      const out = await (await extractor)(texts, { pooling: "mean", normalize: true });
      return out.tolist();
    },
  };
}

/** Deterministic stand-in for tests: each word adds weight to a hashed dimension. */
export function hashingEmbedder(): Embedder {
  return {
    name: "hashing-test-embedder",
    semantic: false,
    async embed(texts) {
      return texts.map((text) => {
        const v = new Array<number>(EMBED_DIM).fill(0);
        for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
          v[createHash("md5").update(w).digest().readUInt16BE(0) % EMBED_DIM] += 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      });
    },
  };
}

let current: Embedder | undefined;

export function configureEmbedder(e: Embedder | undefined): void {
  current = e;
}

export function getEmbedder(): Embedder {
  current ??= env.EMBED_PROVIDER === "hash" ? hashingEmbedder() : localEmbedder();
  return current;
}

export async function embedOne(text: string): Promise<number[]> {
  return (await getEmbedder().embed([text]))[0];
}

export function cosine(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s; // inputs are unit length
}

/** pgvector literal. */
export function toVector(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
}
