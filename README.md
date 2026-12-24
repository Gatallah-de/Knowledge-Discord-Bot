# Synapse

AI news intelligence for Discord: collects tech and world news, uses Claude to summarize and cluster stories, and maps who's in the news.

![Entity network for "germany" over 7 days, rendered by /graph format:network](docs/img/graph-germany.png)

*`/graph topic:germany format:network window:7d` on live data (December 2026): who and what the week's German news
mentions together, colored by type (person, organization, place, product), in clusters Claude named.*

**[See it live](https://gatallah-de.github.io/synapse/)**: today's digests, charts, trends and networks for react, germany and ai, rebuilt daily from the bot's live data. How the hard parts were solved, with the measured numbers: [docs/DESIGN.md](docs/DESIGN.md).

[![CI](https://github.com/Gatallah-de/synapse/actions/workflows/ci.yml/badge.svg)](https://github.com/Gatallah-de/synapse/actions/workflows/ci.yml)

A TypeScript Discord bot that ingests news for a topic (software, current affairs, games, science) from several sources, deduplicates and scores
the items, has Claude summarize them and pull out typed entities, builds an entity co-occurrence graph, and serves
it all through slash commands.

Built with **discord.js 14**, **BullMQ** on **Redis**, **PostgreSQL** with **pgvector**, **Claude Haiku 5.5**,
local sentence embeddings (**transformers.js**), and **graphology** + **node-canvas** for graph images.

- **Story digests**: articles about the same thing are grouped across sources, and each story gets one summary.
- **Topic types**: Claude classifies each topic once (tech, news, gaming, science/space, other); the type picks the
  sources and how relevance is judged, and `type:` on `/digest` and `/follow` corrects it.
- **`/ask`**: answers from the collected stories only, citing them, and says so when they don't cover a question.
- **`/follow`**: a channel gets a topic's digest every day.
- **Measured** ([docs/EVAL.md](docs/EVAL.md)): on 61 labelled items, Claude's entities score 88% F1 against 18% for
  the old heuristic, and it decides whether an item is really about a topic with 97% accuracy against 57% for
  keyword matching.
- **Cheap to run**: about $0.0001 per Claude call, every result cached, a hard monthly cap in code.
- **Self-hosted**: one Docker Compose stack with health checks, a queue dashboard and daily backups
  ([docs/DEPLOY.md](docs/DEPLOY.md)).

---

![Entity graph for "react" over 7 days, rendered by /graph](docs/img/graph-react.png)

*`/graph topic:react format:network window:7d` on live data (December 2026): entities Claude found in a week of
React stories (never React itself), sized by how many stories mention them, colored by type, with Claude's cluster names; entities
with no link to another are listed under the image instead.*

## Commands

| Command | What it does |
|---|---|
| `/digest topic [window] [sources] [type]` | The topic's top stories (from its type's sources unless `sources` is given): articles about the same thing are grouped across sources, each story gets one summary; Prev/Next/Refresh buttons |
| `/ask question [topic]` | Answers from the stored stories only, citing them as [1], [2]…; says so when they don't cover the question |
| `/follow add|remove|list` | A channel gets a topic's digest every day at an hour (UTC); `add` takes `type` too. Defaults to members with Manage Channels; adjustable in Server Settings → Integrations |
| `/graph topic [format] [window] [max]` | Default `chart`: the top 10 entities in the window (default 7d) as a ranked bar chart, by stories mentioning them, colored by type (person, organization, place, product/technology, other), with ↑/↓ against the window of the same length before. `network`: the co-occurrence graph as a PNG, colored by entity type. Its Louvain clusters of 3+ entities, and pairs sharing 2+ stories, are drawn, each group laid out in its own part of the image, every label inside it without overlaps; Claude names each cluster once per set of members. Smaller pairs are listed as "Smaller links", and the 10 most-mentioned entities not drawn as "Also mentioned" with their story counts. `text`: the named clusters, then the links by strength, each with its strongest shared story |
| `/trends topic [window]` | The entities whose mentions rose most against the window of the same length before (default 7d), each with its count change, a per-day sparkline and its best story in the window |
| `/entity name topic [window]` | A card about one entity in the topic's stories (default 7d): Claude's two or three sentences on what they say about it (cached per entity, topic and window until new stories arrive), related entities and the latest 3 stories. `name` autocompletes from the stored entities |
| `/entities topic [limit]` | Debug: recent items with extracted entities; full rows attached as JSON |
| `/inspect id` | Debug: one stored item, including canonical URL, duplicate link and score |
| `/sources` | Lists registered and enabled sources, and which are queried per topic type |
| `/status` | Queues, collected stories, this month's Claude spend against the cap (Manage Channels by default) |

Commands are registered on every startup: to `DEV_GUILD_ID` if set (instant), otherwise globally (can take up to an hour).
`/digest`, `/graph`, `/trends`, `/entity`, `/ask` and `/follow` allow `RATE_LIMIT_PER_MINUTE` uses per user each (default 4), and `/ask` has a
bot-wide daily cap (`ASK_DAILY_LIMIT`, default 100).

## Architecture

```mermaid
flowchart TB
  user(["Discord users"]) <-->|"slash commands, buttons"| bot

  subgraph stack ["Docker Compose stack: synapse"]
    bot["bot<br/>discord.js + all workers"]
    dash["dashboard<br/>bull-board, 127.0.0.1 only"]
    redis[("Redis<br/>BullMQ queues, schedulers,<br/>rate limits")]
    pg[("Postgres + pgvector<br/>items, topics, entities, graph,<br/>analyses, embeddings, ledger, follows")]
    backup["backup<br/>daily pg_dump"]
  end

  subgraph pipeline ["Pipeline: BullMQ workers inside bot"]
    direction LR
    ingest["ingest"] --> enrich["enrich<br/>dedupe, analyze, embed"] --> graphJob["build_graph"]
    maint["maintenance<br/>rescore; prefetch follows every 3 h"] -.-> ingest
    post["digest_post<br/>followed channels"]
  end

  sources[("HN, GitHub, Lobsters, DEV,<br/>Google News, RSS feeds")] --> ingest
  enrich <-->|"cached, capped"| claude[["Claude Haiku 5.5"]]
  enrich --- emb[["all-MiniLM-L6-v2<br/>in-process"]]
  site["publish-site.sh<br/>daily, on the host"] -->|"static HTML"| pages[("GitHub Pages<br/>demo site")]
  bot --- pipeline
  pipeline <--> redis
  pipeline <--> pg
  bot <--> pg
  post -->|"REST"| user
  dash --> redis
  backup --> pg
  site -.->|"builds inside bot"| bot
```

- **Sources** (`src/sources`): Hacker News (Algolia search), Google News (RSS search), GitHub (new repos by stars),
  Lobsters (tag feed), DEV Community (tag, by popularity) and any RSS/Atom feeds listed in `sources.yml`. Each adapter
  has one `search()` that fetches and normalizes, using an injectable `fetch` so tests can replay recorded responses.
  Which sources a topic queries depends on its type:

  | Type | Sources |
  |---|---|
  | tech | Hacker News, GitHub, Lobsters, DEV, tech blogs (GitHub, Cloudflare, Rust, Go, Kubernetes, Mozilla Hacks) |
  | news | Google News, Tagesschau (de), Deutsche Welle, BBC News, BBC Arabic (ar), Al Jazeera Arabic (ar) |
  | gaming | Google News, Eurogamer, PC Gamer, Rock Paper Shotgun |
  | science/space | Google News, Quanta Magazine, NASA, ScienceDaily |
  | other | Google News, Hacker News |

  A feed keeps entries that mention the topic or one of the other names Claude gave it when classifying the topic
  (in a German or Arabic feed, its German or Arabic name; Arabic is matched inside words, which take attached
  prefixes). For a place, Claude also gives match terms when classifying it, in English, German and Arabic: its
  adjective and demonym forms with their inflections ("german", "deutschen"), its first-level regions (all 16 states
  for `germany`) and its largest cities. A feed entry naming one reaches the topic, and Claude's relevance check then
  decides, as for any item (Berlin and Bavaria are inside Germany; "German shepherd" is not about it). Items from a German or Arabic feed are summarized in English, with English entity names, so they match
  topics and appear in the graph like any other. Feeds may be RSS 2.0, RSS 1.0 (RDF, as Deutsche Welle's is) or Atom.
- **Queues and workers** (`src/queue`, `src/workers`): BullMQ on Redis; the bot process runs all workers. Jobs are
  only added in `src/queue/enqueue.ts`, which deduplicates with keys that are released when a job finishes: a repeated
  ingest within `INGEST_MIN_INTERVAL_SECONDS` reuses the last one, and enrich/graph requests collapse into at most one
  running and one pending job per key.
- **Topics** (`item_topics`): every topic an item was found for, accumulated across ingests.
- **Enrichment**: runs only when an item's content changed (content hash). URL canonicalization, cross-source
  duplicate detection (one primary per canonical URL), analysis and an embedding.
- **Low-value filter** (`src/core/lowValue.ts`): betting pages (sportsbooks such as FanDuel and DraftKings, titles
  ending in "Odds" or "Picks", "X vs Y prediction") and press-release or SEO pages (wire services such as PR Newswire
  and openPR, "market size … CAGR" reports, price predictions) are recognized by publisher, domain and title. They are
  not sent to Claude and are off-topic for every topic; `/status` counts them.
- **Analysis** (`src/llm`): one structured Claude call per item returns a short summary, typed entities and the
  technologies it is about. Results are cached by content hash and prompt version, so the same content is never sent
  twice. Before every call the month's spend (ledger: `llm_calls`) plus the call's worst case must stay under
  `LLM_MONTHLY_BUDGET_USD`; past it, or without a key, the bot falls back to a heuristic extractor.
- **Relevance** (`src/embed`): an item stays in a topic's digest if Claude lists the topic among its technologies
  or, for topics that aren't software (`germany`), among the other things the item is about, places inside a
  region included (Berlin for `germany`, asked once per place and cached); or, for items Claude did not analyze, if its embedding is close enough to the topic's. Items from a tag feed (DEV,
  Lobsters) for which Claude lists no technologies at all (usually a bare title) keep the feed's tag. Embeddings are computed
  in-process (no API, no cost) and stored with pgvector.
- **Stories** (`src/core/stories.ts`): a digest groups articles about the same event. Similarity ≥ 0.80 (copies,
  syndicated text) is one story, below 0.55 never. In between, where same-story pairs and different events of one kind
  both fall (a German U-18 roster and a World Juniors roster: 0.57), two articles are grouped if Claude's entities
  share something specific (not the topic, a place or the publisher), or else if Claude says they cover the same event:
  one cached call per pair, at most 30 new ones per digest. A story with several articles gets one Claude summary,
  cached by its articles' content and the topic's type, which picks the prompt: a developer angle for tech topics,
  neutral for news, gaming and science.
- **/ask** (`src/llm/ask.ts`): the question's nearest stored stories (pgvector), and Claude answers from those alone
  with numbered citations.
- **/follow** (`src/core/subscriptions.ts`): each subscription drives a daily job scheduler that posts the digest to
  its channel through the bot's REST API; startup reconciles schedulers with the table.
- **Votes (removed):** digests used to carry 👍/👎 buttons per story. Its table, `story_votes` (migration 0017), is
  kept with the votes cast so far but nothing reads or writes it. Pressing a vote button on an older message gets a
  short note that voting was removed; Prev, Next or Refresh redraws the digest without them.
- **Prefetch** (`src/workers/maintenanceWorker.ts`, `src/core/topicFetches.ts`): every `PREFETCH_EVERY_HOURS`
  (default 3, on the hour: 00:00, 03:00, … UTC; must divide 24) each followed topic is fetched with its type's sources, and new items are
  analyzed and judged right away. A fetch with all of a type's sources is recorded in `topic_fetches`; `/digest` on
  a topic fetched within the interval (plus 30 minutes) answers at once from stored items, says how old they are
  ("fetched 40 min ago"), and fetches anything newer in the background for **Refresh**. Otherwise it fetches and
  waits, as before. The daily post always builds from stored items, so it is at most 3 hours behind.
- **Scoring** (`src/core/scoring.ts`): a story is scored on its primary from all its copies: recency, best
  engagement, number of sources. The breakdown is stored in `score_details`. Recency decays, so a scheduled
  maintenance job rescores the last 30 days every `RESCORE_EVERY_MINUTES`.
- **Graph** (`src/core/graph.ts`, `src/graph/renderImage.ts`): derived from `item_entities`. A build recomputes a
  topic's `MENTIONS` and `CO_OCCURS` weights (number of stories, last 30 days) in SQL, so rebuilding is idempotent.
  Rendered to PNG by `/graph`.
- **Entity names** (`src/core/entityNames.ts`, migration 0020): one node per entity. Names compare case-insensitively
  whatever their type ("Germany" = "germany"), and aliases merge into one name (AfD = Alternative for Germany,
  DW = Deutsche Welle) through `entity_aliases`: seeded in code, and filled with the aliases Claude returns for each
  entity. Claude's aliases must not be common English words (SCOWL sizes 10–35, via `wordlist-english`: "Next",
  "memo", "House" are refused) and, when shorter than 4 characters, must be written in capitals (NRW, F1; not "dc");
  stored ones that fail are removed by maintenance. A name that becomes an alias, or stops being one, gets its items
  linked again by maintenance, from their stored entities. GitHub repository names (a project named `owner/repo` or a
  repo-style slug such as `germany-info`) are not entities. The
  item's publisher (its author or publisher field, feed name and site, under any of their names) and news outlets and
  agencies (Reuters, Anadolu Ajansı, tagesschau…) are never entities, and the topic and its other names are never a
  node of its own graph. `/graph` draws only entities linked to another one, each labelled, and lists the rest as
  "Also mentioned".
- **Schema** (`src/db/migrations`): numbered SQL migrations, applied at startup (or with `npm run migrate`), recorded
  with checksums in `schema_migrations`, serialized with an advisory lock.
- **Config** (`src/config/env.ts`): every variable validated with zod at startup; all problems reported at once.

## Running locally

Requires Node 22 (see `.nvmrc`) and Docker.

```bash
cp .env.example .env          # then set DISCORD_TOKEN and DISCORD_APP_ID
npm ci
```

**Option A: everything in Docker**

```bash
docker compose up -d --build
docker compose logs -f bot
```

The bot applies pending migrations on startup. To run them on their own:
`docker compose run --rm bot node dist/db/migrate.js`.

**Option B: infrastructure in Docker, bot on the host (hot reload)**

```bash
docker compose up -d postgres redis
npm run dev
```

The compose project is called `synapse` and has its own network and volumes, so it can run beside other
stacks. Postgres and Redis are published on **127.0.0.1 only**, on ports `55432` and `56379` by default, chosen to
avoid clashing with a local Postgres or Redis. Override them with `KB_PG_PORT` and `KB_REDIS_PORT` in `.env`.
The `bot` container needs no published ports (Discord bots only make outbound connections).

**Deploying on a server or laptop:** see [docs/DEPLOY.md](docs/DEPLOY.md): Discord application setup, `.env`,
restart policies, the log volume, daily database backups and restores.

## Configuration

All variables are documented in [`.env.example`](.env.example) and validated at startup (a test keeps the two in
sync). Enabled sources, RSS feeds and scoring weights live in [`src/config/sources.yml`](src/config/sources.yml).

## Development

| Script | Purpose |
|---|---|
| `npm run dev` | Run the bot and workers with `tsx` |
| `npm run build` | Compile to `dist/` and copy runtime assets (migrations, `sources.yml`) |
| `npm start` | Run the compiled build |
| `npm run migrate` | Apply pending database migrations |
| `npm run lint` | ESLint (flat config, typescript-eslint) |
| `npm run typecheck` | Type-check `src/`, `scripts/` and `test/` |
| `npm test` | Unit and contract tests (Vitest, no network) |
| `npm run test:integration` | Integration tests against real Postgres and Redis (Testcontainers; needs Docker) |
| `npm run eval` | Evaluation report on the labelled set ([docs/EVAL.md](docs/EVAL.md)) |
| `npm run eval:gate` | The CI gate: fails if entity precision, recall or F1, or relevance precision, recall or accuracy, drops more than 2 points below `src/eval/baseline.json` (`-- --update` stores a new baseline) |
| `npm run check:mermaid` | Renders every Mermaid diagram in `README.md` and `docs/` with mermaid-cli (via npx) and fails on a parse error; the `diagrams` job in CI |

Tests never call the Claude API: `ANTHROPIC_API_KEY` is blanked in the test config, and Claude's responses are replayed
from `test/fixtures/llm`, recorded once with `scripts/recordLlm.ts` (bodies only, no headers or key).

CI (GitHub Actions) runs lint, typecheck, unit tests, the build and a production-dependency audit; the integration
suite; and a Docker smoke test (migrations from the production image, idempotency, a clear error without Discord
credentials).

`scripts/` holds one-off maintenance tools, run with `npx tsx scripts/<name>.ts`.

## Known issues

- The heuristic fallback extractor is noisy (10% precision on the evaluation set); it only runs without a key or
  past the monthly budget.
- Grouping stories starts from one similarity threshold (0.55); very short items can end up alone.

## Costs

Claude Haiku 5.5 at $0.10 / $0.50 per million input / output tokens, with the instructions cached. Measured on the
recorded calls:

| Call | When | Average | Max |
|---|---|---|---|
| Item analysis | once per new item content | $0.00009 | $0.00024 |
| Story summary | once per multi-article story | $0.00014 | |
| Topic classification | once per topic | $0.00004 | $0.0003 (a country, with its match terms) |
| Place check | once per news topic that is not a region; once per place for a region topic | $0.00002 | $0.00010 |
| `/ask` | per question | $0.00012 | $0.00017 |
| `/entity` summary | per entity, topic and window; again when new stories arrive | $0.00016 | $0.00019 |
| Cluster names | once per set of cluster members, all of a network's new clusters in one call | $0.00012 | |

Every result is cached, so a refreshed digest or a repeated post costs nothing. `/status` shows the month's spend;
the cap (`LLM_MONTHLY_BUDGET_USD`, default $5) is checked before every call, and past it the bot falls back to
heuristics and lists stories instead of answering. Embeddings run locally and cost nothing.

## Roadmap

1. **M0, hygiene**: CI, lint, tests, Docker, accurate docs *(done)*
2. **M1, foundation**: validated config, real migrations, tested source adapters (HN fixed; Lobsters, dev.to and RSS added; Reddit removed), integration tests, BullMQ 6 *(done)*
3. **M2, pipeline correctness**: topics as a relation, working dedupe, refreshable jobs, scheduled rescoring, derived graph *(done)*
4. **M3, intelligence**: Claude entities and summaries (cached per item, monthly cost cap), local embeddings in pgvector, evaluation *(done)*
5. **M4, Discord UX**: story digests with summaries, `/ask` with citations, `/follow` subscriptions, rate limits *(done)*
6. **M5, ship**: self-hosted deployment with health checks, queue dashboard, `/status`, docs *(done)*

## Invite

[Invite the bot to your server](https://discord.com/oauth2/authorize?client_id=1411792098641842246)

## License

[MIT](LICENSE)
