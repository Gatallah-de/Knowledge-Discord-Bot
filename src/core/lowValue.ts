// src/core/lowValue.ts: items not worth analyzing or showing in any digest.
//
// Betting pages (odds listings, picks, sportsbook promos) and press-release or SEO pages
// (wire services, "market size and CAGR" reports, price predictions) show up in Google News
// for almost any topic: "Spain v Germany Odds" from FanDuel Sportsbook names Germany, so
// Claude's relevance check kept it. They are recognized here by publisher, domain and title,
// before Claude is asked, and are off-topic for every topic.

export type LowValueReason = "betting" | "press_release";

type Candidate = { title: string | null; url: string | null; author?: string | null };

const lower = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** Sportsbooks and betting-tips sites: by publisher name (Google News) or by domain. */
const BETTING_PUBLISHERS = [
  "fanduel", "draftkings", "betmgm", "caesars sportsbook", "bet365", "betrivers", "pointsbet", "fanatics sportsbook",
  "espn bet", "hard rock bet", "covers", "action network", "oddsshark", "odds shark", "oddschecker", "pickswise",
  "dimers", "bettingpros", "sportsline", "betfair", "william hill", "sportsbook",
];
const BETTING_DOMAINS = [
  "fanduel.com", "draftkings.com", "betmgm.com", "caesars.com", "bet365.com", "betrivers.com", "pointsbet.com",
  "covers.com", "actionnetwork.com", "oddsshark.com", "oddschecker.com", "pickswise.com", "dimers.com",
  "bettingpros.com", "sportsline.com", "betfair.com", "williamhill.com",
];

/** Wire services that publish companies' press releases as they are. */
const PRESS_PUBLISHERS = [
  "pr newswire", "prnewswire", "business wire", "businesswire", "globenewswire", "globe newswire", "ein presswire",
  "einpresswire", "accesswire", "access newswire", "prweb", "openpr", "newsfile", "prlog", "pr.com", "send2press",
  "newswire.com", "cision",
];
const PRESS_DOMAINS = [
  "prnewswire.com", "businesswire.com", "globenewswire.com", "einpresswire.com", "accesswire.com", "accessnewswire.com",
  "prweb.com", "openpr.com", "newsfilecorp.com", "prlog.org", "pr.com", "send2press.com", "newswire.com",
];

const BETTING_TITLES = [
  // ends in odds or picks ("Spain (DEZZY) v Germany (LAVA) Odds"), but not "against the odds"
  /(?<!\b(?:the|all|against|long|defy|defies|defying|beat|beats|beating)\s)\b(odds|picks|best bets?|betting (?:tips|preview|picks)|parlays?|(?:promo|bonus) codes?)\s*$/i,
  // "Prediction, Odds, Picks", "Odds & Prediction"
  /\b(predictions?|odds|picks|best bets?)\s*(?:,|&|and|\/)\s*(predictions?|odds|picks|best bets?)\b/i,
  // a matchup with a prediction or picks: "Germany vs France Prediction", "Lakers vs. Celtics picks for tonight"
  /\b(?:vs\.?|v)\s+\S.*\b(predictions?|picks|odds)\b/i,
  /\b(?:sportsbook|betting) (?:promo|bonus|review)\b/i,
];
const SEO_TITLES = [
  /\bprice predictions?\b/i,
  /\bmarket (?:size|share|growth|report|forecast|analysis|outlook)\b.*(?:\b20\d\d\b|\bcagr\b|\bforecast\b)/i,
  /\bcagr\b/i,
];

function host(url: string | null): string {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** A name in the publisher's, as whole words ("covers" is not in "Discovers"). */
const namedIn = (publisher: string, names: string[]) =>
  names.some((n) => {
    const i = publisher.indexOf(n);
    if (i < 0) return false;
    const before = publisher[i - 1] ?? " ";
    const after = publisher[i + n.length] ?? " ";
    return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
  });

const onDomain = (h: string, domains: string[]) => domains.some((d) => h === d || h.endsWith(`.${d}`));

/** Why an item is low-value (not analyzed, off-topic everywhere), or null if it isn't. */
export function lowValueReason(item: Candidate): LowValueReason | null {
  // A Google News title can still carry its publisher ("… Odds - FanDuel Sportsbook").
  const full = (item.title ?? "").trim();
  const title = full.replace(/\s+[-|–]\s+[^-|–]{2,60}$/, "").trim();
  const publisher = lower(item.author);
  const h = host(item.url);
  const titled = (res: RegExp[]) => res.some((re) => re.test(title) || re.test(full));
  if (namedIn(publisher, BETTING_PUBLISHERS) || onDomain(h, BETTING_DOMAINS) || titled(BETTING_TITLES)) return "betting";
  if (namedIn(publisher, PRESS_PUBLISHERS) || onDomain(h, PRESS_DOMAINS) || titled(SEO_TITLES)) return "press_release";
  return null;
}
