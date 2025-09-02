// src/util/hashing.ts
import crypto from "node:crypto";

/**
 * Normalize a list of input parts into a single string.
 * - null/undefined → ""
 * - numbers → decimal string
 * - everything else → String(...)
 */
function normalizeParts(parts: Array<string | number | null | undefined>): string {
  return parts.map((p) => (p == null ? "" : String(p))).join("|");
}

/**
 * Generate a stable SHA-256 hex hash from arbitrary parts.
 *
 * Example:
 *   const id = hashId(["hn", item.id, item.url]);
 */
export function hashId(parts: Array<string | number | null | undefined>): string {
  const input = normalizeParts(parts);
  return crypto.createHash("sha256").update(input).digest("hex");
}

/**
 * Generate a shorter, UI-friendly hash (8 chars).
 * Still derived from SHA-256, but truncated for display.
 *
 * Example:
 *   const label = shortHash([topic, url]);
 */
export function shortHash(parts: Array<string | number | null | undefined>, length = 8): string {
  return hashId(parts).slice(0, length);
}

/**
 * Direct SHA-1 hash of a single string (handy for canonical_url dedupe).
 */
export function sha1Hex(input: string): string {
  return crypto.createHash("sha1").update(input).digest("hex");
}
