// src/sources/feed.ts
// RSS 2.0, RSS 1.0 (RDF) and Atom → one entry shape. Used by Google News and generic RSS feeds.
import { XMLParser } from "fast-xml-parser";
import { decodeEntities } from "../util/text.js";

export type FeedEntry = {
  id: string | null;
  title: string;
  link: string;
  published: string | null; // ISO-8601
  summary: string | null; // raw HTML/text; callers strip it
  author: string | null;
  /** RSS <source> element (Google News uses it for the publisher). */
  sourceName: string | null;
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  // Always arrays, so single-entry feeds parse the same way.
  isArray: (name) => ["item", "entry", "link", "category"].includes(name),
  processEntities: true,
  htmlEntities: false,
});

type Node = string | number | { "#text"?: string | number; [k: string]: unknown } | undefined | null;

function text(v: Node): string | null {
  if (v == null) return null;
  if (typeof v === "string" || typeof v === "number") return decodeEntities(String(v)).trim() || null;
  const t = v["#text"];
  return t == null ? null : decodeEntities(String(t)).trim() || null;
}

function iso(v: Node): string | null {
  const s = text(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function atomLink(links: unknown): string | null {
  const arr = (Array.isArray(links) ? links : [links]) as Array<{ "@_href"?: string; "@_rel"?: string } | string>;
  const alt = arr.find((l) => typeof l === "object" && l && (!l["@_rel"] || l["@_rel"] === "alternate"));
  if (alt && typeof alt === "object") return alt["@_href"] ?? null;
  const first = arr[0];
  return typeof first === "string" ? first : (first?.["@_href"] ?? null);
}

export class FeedParseError extends Error {
  override name = "FeedParseError";
}

export function parseFeed(xml: string): FeedEntry[] {
  let doc: Record<string, any>;
  try {
    doc = parser.parse(xml);
  } catch (err) {
    throw new FeedParseError(`Unparseable feed: ${(err as Error).message}`);
  }

  if (doc?.rss?.channel) {
    const items: any[] = doc.rss.channel.item ?? [];
    return items
      .map((i): FeedEntry => ({
        id: text(i.guid),
        title: text(i.title) ?? "",
        link: text(i.link?.[0]) ?? "",
        published: iso(i.pubDate) ?? iso(i["dc:date"]),
        summary: text(i["content:encoded"]) ?? text(i.description),
        author: text(i["dc:creator"]) ?? text(i.author),
        sourceName: text(i.source),
      }))
      .filter((e) => e.title && e.link);
  }

  // RSS 1.0 (RDF, e.g. Deutsche Welle): items sit beside the channel, not in it; no guid (the
  // id is the item's rdf:about), and dates are Dublin Core.
  if (doc?.["rdf:RDF"]) {
    const items: any[] = doc["rdf:RDF"].item ?? [];
    return items
      .map((i): FeedEntry => ({
        id: i["@_rdf:about"] ?? null,
        title: text(i.title) ?? "",
        link: text(i.link?.[0]) ?? i["@_rdf:about"] ?? "",
        published: iso(i["dc:date"]),
        summary: text(i["content:encoded"]) ?? text(i.description),
        author: text(i["dc:creator"]),
        sourceName: null,
      }))
      .filter((e) => e.title && e.link);
  }

  if (doc?.feed) {
    const entries: any[] = doc.feed.entry ?? [];
    return entries
      .map((e): FeedEntry => ({
        id: text(e.id),
        title: text(e.title) ?? "",
        link: atomLink(e.link) ?? "",
        published: iso(e.published) ?? iso(e.updated),
        summary: text(e.summary) ?? text(e.content),
        author: text(e.author?.name) ?? (Array.isArray(e.author) ? text(e.author[0]?.name) : null),
        sourceName: null,
      }))
      .filter((e) => e.title && e.link);
  }

  throw new FeedParseError("Not an RSS 2.0, RSS 1.0 or Atom document");
}
