import { describe, expect, it } from "vitest";
import { canonicalizeUrl } from "../../src/util/canonical.js";

describe("canonicalizeUrl", () => {
  it("strips www, default port, fragment, trailing slash and tracking params; sorts the rest", () => {
    expect(
      canonicalizeUrl("https://www.Example.com:443/a/b/?b=2&utm_source=x&a=1&fbclid=y#frag"),
    ).toBe("https://example.com/a/b?a=1&b=2");
  });

  it("keeps the root path slash", () => {
    expect(canonicalizeUrl("https://example.com/")).toBe("https://example.com/");
  });

  it("maps mobile mirror hosts to their canonical host", () => {
    expect(canonicalizeUrl("https://mobile.twitter.com/user/status/1")).toBe(
      "https://twitter.com/user/status/1",
    );
  });

  it("treats URLs that differ only in tracking params as equal", () => {
    const a = canonicalizeUrl("https://blog.dev/post?id=7&utm_campaign=x");
    const b = canonicalizeUrl("https://blog.dev/post?id=7&gclid=abc");
    expect(a).toBe(b);
  });

  it("returns unparseable input unchanged", () => {
    expect(canonicalizeUrl("not a url")).toBe("not a url");
  });
});
