// src/core/entities.ts
// Lightweight entity/keyword extractor tuned for tech/news text.
// - Prefers multi-word phrases (2–5 tokens) and ProperCase tokens
// - Removes stopwords, very short tokens, and pure punctuation
// - Normalizes case but preserves original surface for display

const STOPWORDS = new Set([
  "a","an","and","are","as","at","be","but","by","for","from","has","have","had","he","her","hers",
  "his","i","in","is","it","its","it’s","of","on","or","our","she","so","that","the","their","them",
  "they","this","those","to","was","were","will","with","would","could","should","you","your","we",
  "if","than","then","there","here","over","under","into","up","down","out","about","after","before",
  "not","no","yes","do","does","did","can","may","might","must","just","more","most","less","least",
  "new","latest","best","top","vs","via","why","how","when","what","which","who","whom","whose",
  "using","use","used","using","replace","replacement","consider","discussion","help","need","want",
]);

const MIN_TOKEN = 3;          // ignore tokens shorter than this (after cleanup)
const MAX_PHRASE_TOKENS = 5;  // limit phrase length
const MIN_PHRASE_TOKENS = 2;  // prefer multi-word phrases

function cleanToken(t: string): string {
  return t
    .replace(/[“”"’'`]+/g, "")          // quotes
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, "") // trim non-alnum at edges
    .trim();
}

function isStop(t: string): boolean {
  const k = t.toLowerCase();
  if (k.length < MIN_TOKEN) return true;
  return STOPWORDS.has(k);
}

// An upper-case letter after a lower-case one: WebAssembly, GitHub, PostgreSQL, iPhone, macOS.
const CAMEL = /^[A-Za-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/;

function isGoodStandalone(t: string): boolean {
  if (isStop(t)) return false;
  // Keep ProperCase (React, Rust), CamelCase (WebAssembly, PostgreSQL, iPhone) and acronyms
  return /^[A-Z][a-z0-9]+$/.test(t) || /^[A-Z0-9]{2,}$/.test(t) || CAMEL.test(t);
}

function tokenise(text: string): string[] {
  // Split on whitespace and punctuation boundaries but keep words/numbers
  return text.split(/[\s/|,:;()<>[\]{}\-–—]+/g).map(cleanToken).filter(Boolean);
}

export type Entity = { text: string; type: string };

// Extract entities from a line of text.
// Returns a mix of phrases (2–5 tokens) and quality single tokens.
export function extractEntities(text: string): Entity[] {
  const raw = String(text ?? "").trim();
  if (!raw) return [];

  const tokens = tokenise(raw);

  // Build phrases by sliding window, skipping stopwords at edges
  const phrases: string[] = [];
  for (let w = MAX_PHRASE_TOKENS; w >= MIN_PHRASE_TOKENS; w--) {
    for (let i = 0; i + w <= tokens.length; i++) {
      const slice = tokens.slice(i, i + w);
      if (slice.some(isStop)) continue;
      const phrase = slice.join(" ");
      phrases.push(phrase);
    }
  }

  // Single tokens (strict)
  const singles = tokens.filter(isGoodStandalone);

  // Score & dedupe (favor longer phrases)
  const score = (s: string) => Math.min(5, s.split(" ").length) + (/[A-Z]/.test(s[0]) ? 0.25 : 0);
  const seen = new Set<string>();
  const out: Entity[] = [];

  [...phrases, ...singles].sort((a, b) => score(b) - score(a)).forEach((t) => {
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    // naive typing: TECH-ish if contains non-stopword + lowercase mid-word or has +
    const type =
      /(^[A-Z][a-z0-9]+$|^[A-Z0-9]{2,}$)/.test(t) || CAMEL.test(t) ? "TERM" :
      /[+.-]/.test(t) ? "TERM" :
      t.includes(" ") ? "TERM" : "TERM";
    out.push({ text: t, type });
  });

  // Keep top N; caller can cap further
  return out.slice(0, 30);
}

// Merge two lists (e.g., title + summary)
export function mergeEntities(a: Entity[] = [], b: Entity[] = []): Entity[] {
  const seen = new Set<string>();
  const out: Entity[] = [];
  for (const e of [...a, ...b]) {
    const k = (e?.text ?? "").toLowerCase().trim();
    if (!k) continue;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ text: e.text, type: e.type || "TERM" });
  }
  return out;
}
