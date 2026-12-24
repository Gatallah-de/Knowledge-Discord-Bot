// Inputs shared by the tests and scripts/recordLlm.ts, so the recorded Claude requests match
// the ones the tests make byte for byte. Synthetic, like the evaluation set.
import type { StoryArticle } from "../src/llm/storySummary.js";

export const STORY_TOPIC = "react";

/** Three articles about the same release, in the order the digest ranks them. */
export const STORY_ARTICLES: Array<StoryArticle & { id: string; url: string }> = [
  {
    id: "story-hn",
    url: "https://example.com/react-20-compiler",
    source: "hn",
    title: "React 20 ships a compiler that removes most useMemo calls",
    text: "The React team released version 20 with the React Compiler enabled by default. Meta says most manual memoization in large codebases becomes unnecessary.",
    contentHash: "scenario-story-hn",
  },
  {
    id: "story-devto",
    url: "https://dev.to/example/react-compiler-default",
    source: "devto",
    title: "React Compiler is now on by default in React 20: what changes for your app",
    text: "A walkthrough of upgrading a mid-sized app to React 20, which turns on the compiler by default, and which useMemo and useCallback calls you can delete.",
    contentHash: "scenario-story-devto",
  },
  {
    id: "story-lobsters",
    url: "https://example.org/react-20-notes",
    source: "lobsters",
    title: "Notes on the React 20 release",
    text: "Release notes for React 20: the compiler is on by default, the legacy context API is removed, and React Server Components are stable.",
    contentHash: "scenario-story-lobsters",
  },
];

/** A news story (two articles about one event) for a topic of type news: summarized without a developer angle. */
export const NEWS_STORY_TOPIC = "germany";
export const NEWS_STORY_ARTICLES: Array<StoryArticle & { id: string; url: string }> = [
  {
    id: "news-story-a",
    url: "https://news.example/germany-border-checks",
    source: "gnews",
    title: "Germany to scale back checks at its borders from January 1",
    text: "The interior ministry said fewer stationary checks will be carried out at Germany's land borders from January 1, after a sharp fall in irregular crossings.",
    contentHash: "scenario-news-a",
  },
  {
    id: "news-story-b",
    url: "https://news.example/de/grenzkontrollen",
    source: "rss",
    title: "Weniger Kontrollen an deutschen Grenzen ab 1. Januar",
    text: "Das Bundesinnenministerium reduziert die stationären Kontrollen an den deutschen Landgrenzen. Stichprobenartige Kontrollen sollen weitergehen.",
    contentHash: "scenario-news-b",
  },
];

/** Stored stories for /ask, newest first (the order retrieval hands them to Claude). */
export const ASK_SOURCES = [
  {
    id: "ask-react-hn",
    source: "hn",
    url: "https://example.com/react-20-compiler",
    title: "React 20 ships a compiler that removes most useMemo calls",
    text: "The React team released version 20 with the React Compiler enabled by default. Meta says most manual memoization in large codebases becomes unnecessary.",
    published_at: "2026-12-03T09:00:00.000Z",
  },
  {
    id: "ask-react-lobsters",
    source: "lobsters",
    url: "https://example.org/react-20-notes",
    title: "Notes on the React 20 release",
    text: "Release notes for React 20: the compiler is on by default, the legacy context API is removed, and React Server Components are stable.",
    published_at: "2026-12-02T15:30:00.000Z",
  },
  {
    id: "ask-k8s",
    source: "hn",
    url: "https://example.com/k8s-136",
    title: "Kubernetes 1.36 graduates in-place pod resize to stable",
    text: "Pods can now change CPU and memory requests without restarting.",
    published_at: "2026-12-01T12:00:00.000Z",
  },
  {
    id: "ask-rust",
    source: "lobsters",
    url: "https://example.org/linux-rust-fs",
    title: "Linux 7.2 merges the first Rust-written filesystem driver",
    text: "The kernel's Rust support reaches a milestone as a filesystem driver written in Rust is merged for 7.2.",
    published_at: "2026-11-30T08:00:00.000Z",
  },
];

export const ASK_QUESTION = "What changed in React 20?";
export const ASK_OFF_TOPIC = "Who won the last football world cup?";

/** /entity: what three stories say about one entity (src/llm/entitySummary.ts). Newest first. */
export const ENTITY_TOPIC = "germany";
export const ENTITY_NAME = "Alternative for Germany";
export const ENTITY_STORIES = [
  {
    id: "entity-1",
    source: "gnews",
    title: "AfD leads Saxony-Anhalt poll ahead of state election",
    text: "A new survey puts the Alternative for Germany at 39 percent in Saxony-Anhalt, eight points ahead of the CDU, nine months before the state election.",
  },
  {
    id: "entity-2",
    source: "rss",
    title: "Bundestag debates ban procedure against AfD",
    text: "Members of the Bundestag debated whether to ask the Federal Constitutional Court to examine a ban of the AfD. No vote was held.",
  },
  {
    id: "entity-3",
    source: "rss",
    title: "Domestic intelligence keeps AfD classification as extremist",
    text: "A court upheld the domestic intelligence service's classification of the Alternative for Germany as a confirmed right-wing extremist organization.",
  },
];

/** /graph format:network: two clusters of a germany network to name (src/llm/clusterNames.ts). */
export const CLUSTER_TOPIC = "germany";
export const CLUSTER_INPUTS = [
  {
    key: "scenario-cluster-afd",
    labels: ["Alternative for Germany", "Saxony-Anhalt", "CDU", "Bundestag", "Federal Constitutional Court"],
    titles: ["AfD leads Saxony-Anhalt poll ahead of state election", "Bundestag debates ban procedure against AfD"],
  },
  {
    key: "scenario-cluster-defence",
    labels: ["Lockheed Martin", "Rafael", "North Rhine-Westphalia", "Bundeswehr"],
    titles: ["North Rhine-Westphalia holds talks with Lockheed Martin and Rafael on defence investment"],
  },
];
