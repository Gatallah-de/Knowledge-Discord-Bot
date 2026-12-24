// src/core/entityNames.ts: one name per entity in the graph.
//
// - Names compare case-insensitively ("Germany" = "germany"), whatever type they were given.
// - Aliases merge into one name: abbreviations and full names (AfD = Alternative for Germany,
//   DW = Deutsche Welle), from a stored table (entity_aliases, migration 0020) seeded below and
//   filled with the aliases Claude returns per entity (src/llm/analyze.ts).
// - Publishers and news outlets are not entities: the item's own publisher (author, feed name,
//   site) and a list of news outlets and aggregators are left out.
import { createRequire } from "node:module";
import { pool } from "../db/pg.js";

// Common English words (SCOWL sizes 10–35, via wordlist-english): a one-word alias that is one
// ("Next", "memo", "House", "Bears") could mean anything, so it never merges two names.
const require = createRequire(import.meta.url);
const COMMON_WORDS = new Set(
  ["english", "american", "british"].flatMap((d) =>
    [10, 20, 35].flatMap((n) => (require(`wordlist-english/${d}-words-${n}.json`) as string[]).filter((w) => w === w.toLowerCase())),
  ),
);

/**
 * Whether Claude's alias may merge into a name: not a common English word, and when shorter
 * than 4 characters, written in capitals (NRW, R3F, F1; not "dc", "Mac", "Pa.").
 */
export function aliasAllowed(alias: string): boolean {
  const t = alias.trim();
  const key = entityKey(t);
  if (!key) return false;
  if (!key.includes(" ") && (COMMON_WORDS.has(key) || COMMON_WORDS.has(key.replace(/\.$/, "")))) return false;
  if ([...key].length < 4 && t !== t.toUpperCase()) return false;
  return true;
}

/**
 * A GitHub repository name rather than a thing: a PROJECT named "owner/repo", or a repo-style
 * slug ("germany-info", "Bikepacking-Germany-2021", "react_native_kit"). Other types keep
 * their hyphens (Saxony-Anhalt, COVID-19).
 */
export function isRepoName(e: { text: string; type: string }): boolean {
  if (String(e.type).toUpperCase() !== "PROJECT") return false;
  const t = e.text.trim();
  return /^[\w.-]+\/[\w.-]+$/.test(t) || (!/\s/.test(t) && /[-_]/.test(t));
}

/** The key a name compares by: case, spacing, a leading "the" and trailing punctuation ignored. */
export function entityKey(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/[\s,;:!?)\]]+$/, "")
    .replace(/^[\s([]+/, "");
}

/** Seeded aliases: [canonical label, other names]. Claude adds more as it meets them. */
export const SEED_ALIASES: Array<[string, string[]]> = [
  ["Alternative for Germany", ["AfD", "Alternative für Deutschland"]],
  ["Christian Democratic Union", ["CDU", "Christlich Demokratische Union"]],
  ["Christian Social Union", ["CSU"]],
  ["Social Democratic Party", ["SPD", "Social Democratic Party of Germany", "Sozialdemokratische Partei Deutschlands"]],
  ["Free Democratic Party", ["FDP"]],
  ["Germany", ["Deutschland", "Federal Republic of Germany", "Bundesrepublik Deutschland"]],
  ["European Union", ["EU"]],
  ["United Nations", ["UN"]],
  ["United States", ["US", "U.S.", "USA", "U.S.A.", "United States of America"]],
  ["United Kingdom", ["UK", "U.K."]],
  ["NATO", ["North Atlantic Treaty Organization"]],
  ["Deutsche Welle", ["DW"]],
  ["Kubernetes", ["K8s"]],
  ["JavaScript", ["JS"]],
  ["TypeScript", ["TS"]],
  ["PostgreSQL", ["Postgres"]],
  ["Go", ["Golang"]],
  ["React", ["ReactJS", "React.js"]],
  ["Node.js", ["NodeJS"]],
  ["WebAssembly", ["Wasm", "WASM"]],
  ["AWS", ["Amazon Web Services"]],
];

/**
 * News outlets, agencies and aggregators: never entities, wherever they appear (an item that
 * cites Reuters isn't about Reuters). Keys, as entityKey gives them.
 */
export const NEWS_OUTLETS = new Set(
  [
    "Reuters", "Thomson Reuters", "Associated Press", "AP", "AP News", "AFP", "Agence France-Presse", "dpa",
    "Deutsche Presse-Agentur", "Anadolu Agency", "Anadolu Ajansı", "Anadolu", "Deutsche Welle", "DW", "DW News",
    "tagesschau", "tagesschau.de", "ARD", "ZDF", "BBC", "BBC News", "BBC Arabic", "Al Jazeera", "Al Jazeera Arabic",
    "Al Jazeera English", "CNN", "Bloomberg", "Bloomberg News", "Guardian", "New York Times", "NYT", "Washington Post",
    "Yahoo", "Yahoo News", "Yahoo Finance", "MSN", "Fox News", "NBC News", "CBS News", "ABC News", "NPR", "Politico",
    "Axios", "Spiegel", "Der Spiegel", "Zeit Online", "Die Zeit", "Süddeutsche Zeitung", "FAZ",
    "Frankfurter Allgemeine Zeitung", "Bild", "Welt", "n-tv", "Euronews", "France 24", "Xinhua", "TASS", "Kyodo",
    "EFE", "ANSA", "Google News", "Hacker News", "Lobsters", "DEV", "dev.to", "DEV Community", "Eurogamer",
    "PC Gamer", "Rock Paper Shotgun", "Quanta Magazine", "ScienceDaily",
  ].map(entityKey),
);

/** What each source is called, when it shows up as an entity of its own items. */
const SOURCE_NAMES: Record<string, string[]> = {
  hn: ["Hacker News", "HN"],
  lobsters: ["Lobsters"],
  devto: ["DEV", "dev.to", "DEV Community"],
  gnews: ["Google News"],
};

/** A publisher's name and its site-less form: "11Alive.com" → 11alive.com, 11alive. */
function nameVariants(name: string): string[] {
  const k = entityKey(name);
  if (!k) return [];
  const bare = k.replace(/^www\./, "").replace(/\.(com|net|org|de|co\.uk|uk|info|news|tv|io)$/, "");
  return [...new Set([k, bare, bare.replace(/\s+/g, "")])].filter(Boolean);
}

export type PublisherInfo = { source: string; author: string | null; url: string | null; raw: unknown };

/** Keys naming the item's own publisher: its author or publisher field, feed name, source and site. */
export function publisherKeys(item: PublisherInfo): Set<string> {
  const feed = (item.raw as { feed?: unknown } | null)?.feed;
  const names = [item.author, typeof feed === "string" ? feed : null, ...(SOURCE_NAMES[item.source] ?? [])];
  const keys = new Set(names.flatMap((n) => (n ? nameVariants(n) : [])));
  try {
    // The site itself ("11alive.com"), never shortened: a host like github.com mustn't hide GitHub.
    if (item.url) keys.add(new URL(item.url).hostname.toLowerCase().replace(/^www\./, ""));
  } catch {
    /* not a URL */
  }
  return keys;
}

export type Canonical = { key: string; label: string };
type AliasRow = { alias_key: string; canonical_key: string; canonical_label: string };

let seeded: Promise<void> | null = null;

/** Write the seed aliases once per process (idempotent; a seed overrides nothing Claude added). */
export function ensureSeedAliases(): Promise<void> {
  seeded ??= (async () => {
    // One row per alias key ("Wasm" and "WASM" are one).
    const byKey = new Map(SEED_ALIASES.flatMap(([label, others]) => others.map((o) => [entityKey(o), [entityKey(label), label] as const])));
    const rows = [...byKey].map(([a, [k, l]]) => [a, k, l] as const);
    await pool.query(
      `INSERT INTO entity_aliases (alias_key, canonical_key, canonical_label, source)
       SELECT a, k, l, 'seed' FROM unnest($1::text[], $2::text[], $3::text[]) AS t(a, k, l)
       ON CONFLICT (alias_key) DO UPDATE SET canonical_key = EXCLUDED.canonical_key, canonical_label = EXCLUDED.canonical_label
       WHERE entity_aliases.source = 'seed'`,
      [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])],
    );
  })().catch((err) => {
    seeded = null;
    throw err;
  });
  return seeded;
}

/** The canonical name for each of these keys that is an alias. */
export async function loadAliases(keys: string[]): Promise<Map<string, Canonical>> {
  await ensureSeedAliases();
  const uniq = [...new Set(keys.filter(Boolean))];
  if (!uniq.length) return new Map();
  const { rows } = await pool.query<AliasRow>(
    "SELECT alias_key, canonical_key, canonical_label FROM entity_aliases WHERE alias_key = ANY($1)",
    [uniq],
  );
  return new Map(rows.map((r) => [r.alias_key, { key: r.canonical_key, label: r.canonical_label }]));
}

export const resolveKey = (key: string, aliases: Map<string, Canonical>): string => aliases.get(key)?.key ?? key;

export type NamedEntity = { text: string; type: string; aliases?: string[] };
export type CanonicalEntity = { key: string; label: string; type: string };

/**
 * An item's entities under their canonical names, once each, without its publisher, news
 * outlets and anything in `exclude` (keys).
 */
export async function canonicalEntities(
  entities: NamedEntity[],
  publisher: PublisherInfo | null,
  exclude: Set<string> = new Set(),
): Promise<CanonicalEntity[]> {
  const pubKeys = publisher ? publisherKeys(publisher) : new Set<string>();
  const keys = entities.map((e) => entityKey(e.text));
  const aliases = await loadAliases([...keys, ...pubKeys]);
  // The publisher under its canonical names too: an item from "Deutsche Welle" drops "DW".
  const dropped = new Set([...pubKeys, ...[...pubKeys].map((k) => resolveKey(k, aliases)), ...exclude]);
  const out = new Map<string, CanonicalEntity>();
  entities.forEach((e, i) => {
    const raw = keys[i];
    if (!raw) return;
    const key = resolveKey(raw, aliases);
    if (dropped.has(raw) || dropped.has(key) || NEWS_OUTLETS.has(raw) || NEWS_OUTLETS.has(key) || isRepoName(e)) return;
    const label = aliases.get(raw)?.label ?? e.text.trim();
    const seen = out.get(key);
    // Once each; a cased spelling ("Zenda", PLACE) beats a lower-case one ("zenda", TERM).
    if (!seen || (seen.label === seen.label.toLowerCase() && label !== label.toLowerCase())) out.set(key, { key, label, type: e.type });
  });
  return [...out.values()];
}

/**
 * Store the aliases Claude gave for these entities (AfD for Alternative for Germany). An
 * alias that is already known, or is itself an entity others are merged into, is kept as it
 * is. Returns the keys that became aliases, so items linked under them can be relinked.
 */
export async function learnAliases(entities: NamedEntity[]): Promise<string[]> {
  const pairs = entities.flatMap((e) => (e.aliases ?? []).map((a) => ({ canonical: e.text.trim(), alias: a })));
  if (!pairs.length) return [];
  const allKeys = pairs.flatMap((p) => [entityKey(p.canonical), entityKey(p.alias)]);
  const known = await loadAliases(allKeys);
  const targets = new Set(
    (await pool.query<{ k: string }>("SELECT DISTINCT canonical_key AS k FROM entity_aliases WHERE canonical_key = ANY($1)", [allKeys])).rows.map((r) => r.k),
  );
  const fresh = new Map<string, { key: string; label: string; text: string }>();
  for (const p of pairs) {
    const ck = entityKey(p.canonical);
    const target = known.get(ck) ?? { key: ck, label: p.canonical };
    const ak = entityKey(p.alias);
    if (!ak || !aliasAllowed(p.alias) || ak === target.key || known.has(ak) || targets.has(ak) || fresh.has(ak)) continue;
    if (NEWS_OUTLETS.has(ak) !== NEWS_OUTLETS.has(target.key)) continue; // an outlet and a non-outlet aren't one thing
    fresh.set(ak, { ...target, text: p.alias.trim() });
  }
  if (!fresh.size) return [];
  const entries = [...fresh.entries()];
  const { rows } = await pool.query<{ alias_key: string }>(
    `INSERT INTO entity_aliases (alias_key, canonical_key, canonical_label, source, alias_text)
     SELECT a, k, l, 'claude', x FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS t(a, k, l, x)
     ON CONFLICT (alias_key) DO NOTHING RETURNING alias_key`,
    [entries.map((e) => e[0]), entries.map((e) => e[1].key), entries.map((e) => e[1].label), entries.map((e) => e[1].text)],
  );
  return rows.map((r) => r.alias_key);
}

/**
 * Remove Claude's aliases that aliasAllowed rejects (stored before the rule, or spelled so):
 * judged by the spelling Claude used, else by the key alone. Returns the canonical keys they
 * pointed to, so items merged under them can be linked again (markForRelink).
 */
export async function pruneAliases(): Promise<{ removed: string[]; canonicalKeys: string[] }> {
  const { rows } = await pool.query<{ alias_key: string; canonical_key: string; alias_text: string | null }>(
    "SELECT alias_key, canonical_key, alias_text FROM entity_aliases WHERE source = 'claude'",
  );
  const bad = rows.filter((r) => !aliasAllowed(r.alias_text ?? r.alias_key));
  if (!bad.length) return { removed: [], canonicalKeys: [] };
  await pool.query("DELETE FROM entity_aliases WHERE source = 'claude' AND alias_key = ANY($1)", [bad.map((r) => r.alias_key)]);
  return { removed: bad.map((r) => r.alias_key), canonicalKeys: [...new Set(bad.map((r) => r.canonical_key))] };
}
