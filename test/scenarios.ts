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

