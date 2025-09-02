// src/util/canonical.ts

/** Common junk params used by trackers/analytics that we want to drop */
const TRACKING_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "utm_name", "utm_cid", "utm_reader", "utm_viz_id", "utm_pubreferrer",
  "ga_source", "ga_medium", "ga_campaign", "ga_content",
  "fbclid", "gclid", "yclid", "mc_cid", "mc_eid", "cmpid", "msclkid",
  "igshid", "ref", "ref_src", "ref_url",
]);

/**
 * Hosts that are mirrors, mobile subdomains, or redirectors.
 * If value = "", drop the host entirely (these are just redirectors).
 * If value = something else, replace with that canonical host.
 */
const MIRROR_HOSTS: Record<string, string> = {
  "mobile.twitter.com": "twitter.com",
  "m.facebook.com": "facebook.com",
  "m.youtube.com": "youtube.com",
  "l.facebook.com": "facebook.com",
  "link.medium.com": "medium.com",
  "news.google.com": "", // just a redirector, better to drop entirely
};

/** Normalize hostname by stripping www and replacing mirrors/redirectors */
function normalizeHost(host: string): string {
  const h = host.toLowerCase();
  const bare = h.startsWith("www.") ? h.slice(4) : h;

  if (bare in MIRROR_HOSTS) {
    return MIRROR_HOSTS[bare] || bare;
  }
  return bare;
}

/**
 * Canonicalize a URL string for deduplication.
 * - Lowercase + strip "www."
 * - Replace/remove known mirror/redirect hosts
 * - Drop tracking params (utm, fbclid, gclid, etc.)
 * - Sort remaining params for stability
 * - Remove anchors (#hash) and default ports (:80, :443)
 * - Trim trailing "/" except for root
 *
 * If parsing fails, returns the input unchanged.
 */
export function canonicalizeUrl(input: string): string {
  try {
    const u = new URL(input);

    // Drop hash fragments
    u.hash = "";

    // Normalize host
    const normalizedHost = normalizeHost(u.hostname);
    if (normalizedHost === "") {
      // Redirector hosts → return path/query only
      return u.search ? u.search : u.pathname || input;
    }
    u.hostname = normalizedHost;

    // Remove default ports
    if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) {
      u.port = "";
    }

    // Strip tracking params, keep the rest sorted
    const kept: string[] = [];
    for (const [k, v] of u.searchParams.entries()) {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) {
        kept.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
    }
    kept.sort();
    u.search = kept.length ? `?${kept.join("&")}` : "";

    // Remove trailing slash (unless root)
    if (u.pathname !== "/" && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1);
    }

    return u.toString();
  } catch {
    return input;
  }
}
