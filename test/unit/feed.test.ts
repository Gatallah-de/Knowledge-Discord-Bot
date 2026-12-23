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

  it("handles a single-item feed and decodes entities", () => {
    const xml = `<rss><channel><item><title>Tom &amp; Jerry &#8217;26</title><link>https://x.example/a</link></item></channel></rss>`;
    expect(parseFeed(xml)).toEqual([expect.objectContaining({ title: "Tom & Jerry ’26", link: "https://x.example/a", published: null })]);
  });

  it("rejects documents that are not feeds", () => {
    expect(() => parseFeed("<html><body>hi</body></html>")).toThrow(FeedParseError);
  });
});
