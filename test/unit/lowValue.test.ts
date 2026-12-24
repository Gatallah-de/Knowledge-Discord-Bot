import { describe, expect, it } from "vitest";
import { lowValueReason } from "../../src/core/lowValue.js";

const gnews = "https://news.google.com/rss/articles/CBMi-example";
const item = (title: string, author: string | null = null, url: string = gnews) => ({ title, author, url });

describe("lowValueReason", () => {
  it("recognizes betting pages by publisher, domain and title", () => {
    expect(lowValueReason(item("Spain (DEZZY) v Germany (LAVA) Odds", "FanDuel Sportsbook"))).toBe("betting");
    expect(lowValueReason(item("Spain (DEZZY) v Germany (LAVA) Odds"))).toBe("betting");
    expect(lowValueReason(item("Germany vs. France Prediction, Odds, Picks for March 26"))).toBe("betting");
    expect(lowValueReason(item("Bayern Munich vs Dortmund prediction and best bets"))).toBe("betting");
    expect(lowValueReason(item("NFL Week 17 Expert Picks"))).toBe("betting");
    expect(lowValueReason(item("Celtics at Knicks: our picks - Action Network", null))).toBe("betting");
    expect(lowValueReason(item("Bundesliga matchday 16 preview", "DraftKings Network"))).toBe("betting");
    expect(lowValueReason(item("Bundesliga matchday 16 preview", null, "https://sportsbook.draftkings.com/news/x"))).toBe("betting");
    expect(lowValueReason(item("Top sportsbook promo codes for the holidays"))).toBe("betting");
  });

  it("recognizes press releases and SEO pages", () => {
    expect(lowValueReason(item("Kubernetes Market Size, Share, Trends and Forecast 2026-2033 | CAGR of 23.1%", "openPR.com"))).toBe("press_release");
    expect(lowValueReason(item("Acme Corp announces Kubernetes platform", "PR Newswire"))).toBe("press_release");
    expect(lowValueReason(item("Acme Corp announces Kubernetes platform", null, "https://www.globenewswire.com/news-release/1"))).toBe("press_release");
    expect(lowValueReason(item("PostgreSQL Database Market Report 2027: growth, trends and forecast"))).toBe("press_release");
    expect(lowValueReason(item("Bitcoin Price Prediction 2027"))).toBe("press_release");
  });

  it("leaves real news alone, including look-alike words and publishers", () => {
    const fine = [
      item("Germany beats France against the odds", "Reuters"),
      item("Germany wins despite long odds", "AP News"),
      item("Scientists confirm Einstein's predictions about gravitational waves", "Live Science"),
      item("Trump picks a new ambassador to Germany", "Reuters"),
      item("Germany names U-18 national team for Women's World Championships", "The Hockey News"),
      item("Germany's chemical industry braces for a tougher 2027", "CNBC"),
      item("JWST discovers a carbon-rich exoplanet atmosphere", "Discover Magazine"),
      item("Webb discovers water ice", "Discovers"),
      item("Precision agriculture startups raise funding in Germany", "Precision Ag News"),
      item("React 20 ships a compiler that removes most useMemo calls", null, "https://example.com/react-20"),
      item("Kubernetes 1.36 graduates in-place pod resize to stable", null, "https://kubernetes.io/blog/x"),
      item("Germany's market share of EV sales rises", "electrive.com"),
    ];
    for (const i of fine) expect(lowValueReason(i), i.title).toBeNull();
  });

  it("copes with a missing title, publisher or URL", () => {
    expect(lowValueReason({ title: null, url: null })).toBeNull();
    expect(lowValueReason({ title: "Odds", url: "not a url" })).toBe("betting");
  });
});
