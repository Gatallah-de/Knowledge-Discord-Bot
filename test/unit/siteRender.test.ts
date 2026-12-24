import { describe, expect, it } from "vitest";
import { esc, renderSite, safeUrl, type SiteData } from "../../src/site/render.js";

const data = (): SiteData => ({
  generatedAt: new Date("2026-12-24T06:30:00Z"),
  howItWorks: { model: "claude-haiku-5-5", budgetUsd: 5, spentUsd: 0.21, eval: { entityF1: 0.88, relevanceAccuracy: 0.97 } },
  topics: [
    {
      topic: "react",
      typeLabel: "Tech",
      articles: 42,
      stories: [
        {
          title: "React 20 <ships> a compiler",
          url: "https://example.com/react-20?a=1&b=2",
          meta: "3h ago · Hacker News",
          summary: "The compiler is on by default.",
          related: [{ title: "Notes", url: "javascript:alert(1)", source: "Lobsters" }],
        },
      ],
      chart: "img/react-chart.png",
      network: null,
      clusters: [],
      trends: [{ label: "Next.js", change: "↑5", counts: "2 → 7", category: "product / technology", spark: "▁▃█", story: null }],
    },
  ],
});

describe("demo site", () => {
  it("escapes text and allows only http(s) links", () => {
    expect(esc(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
    expect(safeUrl("javascript:alert(1)")).toBe("#");
    expect(safeUrl("https://x.example/?a=1&b=2")).toBe("https://x.example/?a=1&amp;b=2");
  });

  it("renders each topic's digest, chart, trends and network, and how it works", () => {
    const html = renderSite(data());
    expect(html).toContain('<section id="react" class="topic">');
    expect(html).toContain("React 20 &lt;ships&gt; a compiler");
    expect(html).toContain('href="https://example.com/react-20?a=1&amp;b=2"');
    expect(html).not.toContain("javascript:");
    expect(html).toContain('src="img/react-chart.png"');
    expect(html).toContain("No cluster large enough to draw yet.");
    expect(html).toContain("<code class=\"spark\">▁▃█</code>");
    expect(html).toContain('<section id="how" class="how">');
    expect(html).toContain("entity F1 88%");
    expect(html).toContain("Last built 2026-12-24 06:30 UTC");
  });
});

describe("site meta", () => {
  it("shows fixed UTC times and leaves out zero engagement", async () => {
    const { siteTime, siteEngagement } = await import("../../src/site/build.js");
    expect(siteTime("2026-12-24T09:05:00Z")).toBe("24 Dec, 09:05 UTC");
    expect(siteTime(null)).toBeNull();
    expect(siteEngagement("0 ♥")).toBeNull();
    expect(siteEngagement("12 points")).toBe("12 points");
    expect(siteEngagement("105 ♥")).toBe("105 ♥");
  });
});
