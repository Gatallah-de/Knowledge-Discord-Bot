# Design notes

The problems that shaped this bot, what was tried, and what it does now. The numbers come from the
labelled evaluation set ([EVAL.md](EVAL.md), checked in CI against `src/eval/baseline.json`) and
from the live deployment's database and cost ledger (2026-12-23 to 2026-12-24: 821 items over 7
topics).

## 1. Matching by meaning, not by words

**Problem.** The original bot kept an article if its text contained the topic's word. That lets
look-alikes through ("rust on cars" for Rust, "New Germany, Minnesota" for Germany), and drops
articles that are about the topic without naming it in the way a keyword expects. For news
topics it was worse: a relevance rule written for software rejected every Google News item about
Germany (0 of 50 on-topic).

**What it does now.**

- **Topic types.** Claude classifies each topic once (tech, news, gaming, science, other) and
  stores it. The type picks the sources and the relevance rule, and `/digest type:` corrects it.
- **Relevance from Claude's analysis.** One call per article returns its entities (typed, with
  aliases), a summary and the technologies it covers. An item is on-topic when its entities or
  technologies name the topic, or one of the topic's aliases.
- **Places inside a region.** For a country, an item that names only a state or city inside it
  (Saxony-Anhalt, Port of Hamburg) is on-topic. Claude answers "is this place inside Germany?"
  once per place, and the answer is cached.
- **Match terms for feeds.** When a place topic is classified, Claude also returns its
  adjective and demonym forms and its main regions and cities in English, German and Arabic
  ("german", "deutsche", the 16 states, the 10 largest cities): 70 terms for germany. Feeds use them
  to decide what reaches the topic; Claude's relevance check still decides what is shown.
- **Embeddings** (all-MiniLM-L6-v2, local, in pgvector) are the fallback when Claude is
  unavailable or past the budget, and they group stories (section 4).

**Measured.**

| Relevance on 61 labelled items | precision | recall | accuracy |
|---|---|---|---|
| keyword match | 65% | 78% | 57% |
| embedding similarity (0.3) | 91% | 71% | 75% |
| Claude's analysis | **100%** | **95%** | **97%** |

- Keyword matching lets 16 of the 17 look-alikes through; Claude rejects all 17.
- germany on Google News: 0 → 40 of 50 items on-topic once entities counted, not only
  technologies.
- Match terms on the same feed downloads: Deutsche Welle 1 → 4 items in the last 24 hours (30 → 45
  in the whole feed), Tagesschau 6 → 11 (8 → 15); Claude judged all of them on-topic.
- Claude's two misses (k2, y3) are items that list the tools but never name Kubernetes or Python.

## 2. A cost cap, and never paying twice

**Problem.** An LLM in a pipeline that re-collects the same articles every few hours, and that
redraws digests on every button press, can cost far more than it needs to, and a bug or a loop
can spend without limit.

**What it does now.**

- **One small model** (Claude Haiku 5.5) through one client, `src/llm/client.ts`. Every call is
  written to a ledger (`llm_calls`: purpose, tokens, cost, success).
- **A monthly cap in code** (`LLM_MONTHLY_BUDGET_USD`, default $5), checked against the ledger
  before every call. Past it, the bot falls back: heuristic entities, embedding relevance, and
  digests that list stories instead of summarizing them. A spending limit at the provider backs
  it up.
- **Everything is cached by what it depends on**, and the prompt version is part of every key,
  so a changed prompt is the only reason to call again:

  | Result | Cached by |
  |---|---|
  | article analysis | content hash + prompt version |
  | story summary | the members' content hashes + topic type + prompt version |
  | same-event answer | the pair of articles |
  | place check | place + region |
  | topic type and match terms | topic |
  | `/entity` summary | entity + topic + window, with the ids of the stories it was written from |
  | cluster name | the cluster's member set |

- **Paging, refreshing and posting reuse it all**: a digest shown again, a page turned or a daily
  post costs nothing. The system prompt is sent with prompt caching, which cuts the input cost of
  repeated instructions.
- **Tests and CI never call Claude**: responses are recorded once (bodies only, no key) and
  replayed by request hash. A changed prompt fails the replay until it is re-recorded.

**Measured** (live ledger, first two days):

| Call | Calls | Average cost |
|---|---|---|
| article analysis | 1,905 | $0.000115 |
| same-event check | 113 | $0.000068 |
| story summary | 44 | $0.000103 |
| place check | 27 | $0.000043 |
| topic classification | 14 | $0.000117 |
| cluster names (31 clusters in 9 calls) | 9 | $0.000117 |
| `/ask` | 5 | $0.000204 |
| `/entity` summary | 4 | $0.000165 |
| **total** | **2,121** | **$0.237**, no failed calls |

The 1,905 analyses cover 815 items: two deliberate re-analyses after prompt changes (523 and 584
items) account for the rest. In normal running one followed topic costs about $0.01–0.02 a day,
or $0.20–0.50 a month.

## 3. Paging within a snapshot

**Problem.** Seen live on `/digest topic:germany`: page 1 showed Google News stories, but after
Next and then Prev the digest had become "page 1/1" with 2 DEV stories. Each button press re-ran
the query, and in between Claude's relevance check had finished and filtered out the items that
were still unjudged when the first page was drawn.

**What it does now.**

- **Snapshots.** The first view saves the result set (`digest_snapshots`: story groups, their
  order, and the page each story is on). Prev and Next page within it, so the same stories come
  back in the same order whatever was collected or judged since. Only Refresh takes a new
  snapshot, and an expired one (after 30 days) says so.
- **Wait, then mark.** `/digest` and Refresh wait up to 12 seconds for Claude to judge new
  items before taking the snapshot. Anything still unjudged is shown marked "⏳ not checked yet",
  never silently swapped out later.
- **Pages that always fit.** Discord embeds are capped at 4,096 characters and Google News links
  are 150–700 characters each. Pages are laid out when the snapshot is taken: each story counts at
  its largest possible size, a story that doesn't fit moves to the next page, and markdown is never
  cut.
- **Summaries end at a sentence boundary**, never mid-sentence.

**Measured.** The live check (`/digest topic:germany window:24h`) took 7.5 seconds and returned 51
stories from 60 articles; after Next then Prev, page 1 came back exactly as first shown.
Regression tests drive the real button handler: show page 1, let the relevance check hide stories
and a new top story arrive, press Next then Prev, and expect the same page.

## 4. Grouping articles into events

**Problem.** Grouping by embedding similarity alone merges different events that read alike.
Live on germany: "Germany Names U-18 National Team For Women's World Championships" and "Germany
Announces Roster For 2027 World Juniors" became one story at similarity 0.569, above the 0.55
threshold. Requiring a shared entity would not fix it: they share Germany, which is the topic, and
two articles about the React 20 release share only React, which is also the topic.

**What it does now** (`src/core/stories.ts`):

- **Similarity of 0.8 or more** (the same wording, e.g. one article from two publishers): the
  same story.
- **Between 0.55 and 0.8**: the same story if the two share something specific, meaning an entity
  that is not a place, the topic itself or the publisher.
- **Otherwise Claude decides**: one short call asks whether both cover the same event. The answer
  is cached per pair, and at most 30 new questions are asked per digest, most similar pairs first.
  Without an answer, a pair stays apart.
- Exact duplicates (the same canonical URL from several sources) are merged before any of this,
  and their sources are listed on the story.

**Measured.** All 4 labelled pairs in `test/fixtures/eval/story-pairs.json` come out right:
the U-18 and World Juniors rosters stay apart (Claude), the same article from two publishers merges
(wording), and both React 20 pairs merge (Claude). A germany digest's first same-event checks cost
about $0.003; after that the cached answers are free.

## 5. Publishers, aliases and the entity graph

**Problem.** The first live `/graph topic:germany` drew 50 nodes, most unlabelled, with two hubs
for the topic itself ("germany" and "Germany"), and the publishers as entities: Deutsche Welle, DW,
tagesschau, Reuters, Anadolu Ajansı. AfD and "Alternative for Germany" were separate nodes.

**What it does now** (`src/core/entityNames.ts`, `src/core/graph.ts`):

- **One node per entity**, keyed by a normalized name (Unicode-normalized, case-folded, a leading
  "the" and trailing punctuation removed). The best-cased spelling becomes the label.
- **Never the topic**: the topic's own names and aliases are left out of every graph and chart.
- **Never the publisher**: Claude's prompt names the item's publisher and tells it to skip it, and
  a list of news outlets and source names removes any that slip through.
- **Aliases** come from a seed list (AfD = Alternative for Germany, DW = Deutsche Welle, K8s =
  Kubernetes, …) and from Claude's analysis, which returns each entity's aliases. Claude's
  aliases are refused when they are common English words, or shorter than 4 characters and not
  all capitals ("next" for Next.js, "memo" for React.memo), so AfD, DW and NATO stay.
- **No repository names**: GitHub owner/repo names and repo-style slugs are not entities.
- **Drawn with judgment.** `/graph` defaults to a top-10 bar chart colored by entity type, with
  the change against the previous window. The network view draws only Louvain clusters of 3 or
  more entities, or pairs that share at least 2 stories. Each cluster is named once by Claude,
  each connected group is laid out in its own part of the image, and no label overlaps another or
  leaves the image. The rest is listed as "Smaller links" and "Also mentioned".

**Measured.**

- The germany graph went from 50 nodes with duplicate topic hubs and publishers to 21 linked,
  labelled entities, with Alternative for Germany as one node (8 stories).
- Re-analysis with the publisher-aware prompt covered 584 items for $0.069. Claude supplied 284
  aliases (358 now), and 3,222 nodes from the old naming were deleted.
- The alias rule removed 28 of Claude's 284 aliases (next, memo, node, rest, house, …).
- Entity extraction on the labelled set: precision 87%, recall 89%, F1 88%, against 10%, 75% and
  17% for the heuristic extractor it replaced, which buried names in phrases like "Running
  SQLite".

## How quality is kept

- **A labelled evaluation set** of 61 items over 9 topics, including 17 look-alikes, plus
  labelled story pairs. It is listed in [EVAL.md](EVAL.md) for spot checks.
- **A CI gate.** `npm run eval:gate` replays Claude's recorded answers and fails the build if entity
  precision, recall or F1, or relevance precision, recall or accuracy, drops more than 2 points
  below the stored baseline.
- **Tests:** about 150 unit tests and 140 integration tests (Postgres and Redis in containers).
  Every commit has to pass them on its own.
- **Live checks** in a test channel after every change, with real commands on the deployed bot.
