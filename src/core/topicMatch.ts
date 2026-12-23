// src/core/topicMatch.ts
// Word-boundary topic matching with a few aliases. Used where a source cannot search
// server-side (feeds) or searches too loosely (HN matches URLs and comments).
// Also matches a topic against the technologies Claude lists for an item (src/embed/relevance.ts).

const TOPIC_ALIASES: Record<string, string[]> = {
  ai: ["ai", "artificial intelligence", "machine learning", "ml", "neural network", "llm", "llms"],
  react: ["react", "reactjs", "react.js"],
  javascript: ["javascript", "js", "ecmascript", "node.js", "nodejs"],
  typescript: ["typescript", "ts"],
  kubernetes: ["kubernetes", "k8s"],
  rust: ["rust", "rustlang"],
  golang: ["golang", "go"],
  postgres: ["postgres", "postgresql"],
  postgresql: ["postgresql", "postgres"],
  webassembly: ["webassembly", "wasm"],
  wasm: ["wasm", "webassembly"],
};

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function topicTerms(topic: string): string[] {
  const t = topic.trim().toLowerCase();
  return TOPIC_ALIASES[t] ?? [t];
}

/** Arabic script: words take attached prefixes ("لألمانيا", to Germany), so no word boundaries. */
const ARABIC = /\p{Script=Arabic}/u;

function termRegExp(term: string): RegExp {
  if (ARABIC.test(term)) return new RegExp(escapeRegExp(term), "u");
  // Unicode-aware word boundaries: the term must not touch a letter or digit on either side.
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(term)}($|[^\\p{L}\\p{N}])`, "iu");
}

/** Matches text mentioning the topic, its built-in aliases, or the other names given. */
export function topicMatcher(topic: string, aliases: string[] = []): (text: string | null | undefined) => boolean {
  const terms = new Set([...topicTerms(topic), ...aliases.map((a) => a.trim().toLowerCase()).filter(Boolean)]);
  const rx = [...terms].map(termRegExp);
  return (text) => !!text && rx.some((r) => r.test(text));
}

/** Lowercase alphanumeric slug, as used by tag-based APIs (dev.to, Lobsters). */
export function topicSlug(topic: string): string {
  return topic.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Canonical form of a topic for storage and lookups: trimmed, single-spaced, lowercase. */
export function normalizeTopic(topic: string): string {
  return topic.trim().replace(/\s+/g, " ").toLowerCase();
}
