import { describe, expect, it } from "vitest";
import { FeedParseError, parseFeed } from "../../src/sources/feed.js";
import { fixture } from "../helpers/fakeFetch.js";

describe("parseFeed", () => {
  it("reads Atom entries", () => {
    const entries = parseFeed(fixture("atom-feed.xml"));
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ title: "Announcing rustup 1.29.4", author: "Example Author" });
    expect(entries[1].link).toMatch(/^https:\/\//);
    expect(entries[1].published).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("reads RSS 2.0 items", () => {
    const entries = parseFeed(fixture("rss2-feed.xml"));
    expect(entries.map((e) => e.title)).toEqual([
      "What if your data analytics agent can learn in between requests?",
      "Highlights from Git 2.98",
    ]);
    expect(entries[1].published).toBe("2026-12-21T17:30:16.000Z");
  });

  it("reads RSS 1.0 (RDF) items, which sit beside the channel", () => {
    const entries = parseFeed(fixture("rss1-dw-feed.xml"));
    expect(entries.map((e) => e.title)).toEqual([
      "Ukraine: Christmas holiday ceasefire goes into effect",
      "El Nino fueled mudslides kill dozens in Peru",
      "AfD remigration plans in Saxony-Anhalt: How far can they go?",
    ]);
    expect(entries[2]).toMatchObject({
      id: expect.stringMatching(/^https:\/\/www\.dw\.com\/en\/afd-remigration/),
      link: expect.stringMatching(/^https:\/\/www\.dw\.com\/en\//),
      published: "2026-12-23T19:18:00.000Z",
      sourceName: null,
    });
    expect(entries[2].summary).toContain('a "remigration coordination office."'); // &quot; decoded
  });

  it("reads a single-item RSS 1.0 feed, taking the link from rdf:about if missing", () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel rdf:about="https://x.example/feed"><title>X</title></channel><item rdf:about="https://x.example/a"><title>Only one</title></item></rdf:RDF>`;
    expect(parseFeed(xml)).toEqual([expect.objectContaining({ id: "https://x.example/a", title: "Only one", link: "https://x.example/a" })]);
  });

  it("handles a single-item feed and decodes entities", () => {
    const xml = `<rss><channel><item><title>Tom &amp; Jerry &#8217;26</title><link>https://x.example/a</link></item></channel></rss>`;
    expect(parseFeed(xml)).toEqual([expect.objectContaining({ title: "Tom & Jerry ’26", link: "https://x.example/a", published: null })]);
  });

  it("rejects documents that are not feeds", () => {
    expect(() => parseFeed("<html><body>hi</body></html>")).toThrow(FeedParseError);
  });
});
