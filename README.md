# Knowledge Discord Bot

[![CI](https://github.com/Gatallah-de/Knowledge-Discord-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Gatallah-de/Knowledge-Discord-Bot/actions/workflows/ci.yml)

A TypeScript Discord bot that ingests tech news for a topic from several sources, deduplicates and scores
the items, extracts entities, builds an entity co-occurrence graph, and serves it all through slash commands.

Built with **discord.js 14**, **BullMQ** on **Redis**, **PostgreSQL**, and **graphology** + **node-canvas** for graph images.

> **Status: under active rewrite.** M2 (pipeline correctness) is done: topics accumulate, duplicates are linked
> across sources, digests refresh, scores stay current and the graph is derived rather than accumulated.
> Entity extraction is still heuristic until M3 (see [Known issues](#known-issues)).

---

## Commands

| Command | What it does |
|---|---|
| `/digest topic [window] [sources]` | Queues an ingest for the topic, then shows the top-scored items with Prev/Next/Refresh buttons |
| `/graph topic [max] [format] [window]` | Entity co-occurrence graph as text, or as a PNG (ForceAtlas2 layout, Louvain communities) |
| `/entities topic [limit]` | Debug: recent items with extracted entities; full rows attached as JSON |
| `/inspect id` | Debug: one stored item, including canonical URL, duplicate link and score |
| `/sources` | Lists registered and enabled sources |
| `/schedule topic sources window when` | Admin only: schedules a digest post to a webhook |

Commands are registered on every startup: to `DEV_GUILD_ID` if set (instant), otherwise globally (can take up to an hour).

## Architecture

```
Discord ──▶ bot (src/bot) ──publish──▶ [ingest] ──▶ [enrich] ──▶ [build_graph]
                │                         │            │              │        [maintenance]
                │                         ▼            ▼              ▼        rescore + rebuild
                └──── reads ────▶ Postgres: items, item_topics, item_entities, nodes, edges
```

- **Sources** (`src/sources`): Hacker News (Algolia search), Google News (RSS search), GitHub (new repos by stars),
  Lobsters (tag feed), DEV Community (tag, by popularity) and any RSS/Atom feeds listed in `sources.yml`. Each adapter
  has one `search()` that fetches and normalizes, using an injectable `fetch` so tests can replay recorded responses.
- **Queues and workers** (`src/queue`, `src/workers`): BullMQ on Redis; the bot process runs all workers. Jobs are
  only added in `src/queue/enqueue.ts`, which deduplicates with keys that are released when a job finishes: a repeated
  ingest within `INGEST_MIN_INTERVAL_SECONDS` reuses the last one, and enrich/graph requests collapse into at most one
  running and one pending job per key.
- **Topics** (`item_topics`): every topic an item was found for, accumulated across ingests.
- **Enrichment**: runs only when an item's content changed (content hash). URL canonicalization, cross-source
  duplicate detection (one primary per canonical URL), entity extraction.
- **Scoring** (`src/core/scoring.ts`): a story is scored on its primary from all its copies: recency, best
  engagement, number of sources. The breakdown is stored in `score_details`. Recency decays, so a scheduled
  maintenance job rescores the last 30 days every `RESCORE_EVERY_MINUTES`.
- **Graph** (`src/core/graph.ts`, `src/graph/renderImage.ts`): derived from `item_entities`. A build recomputes a
  topic's `MENTIONS` and `CO_OCCURS` weights (number of stories, last 30 days) in SQL, so rebuilding is idempotent.
  Rendered to PNG by `/graph`.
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

The compose project is called `knowledge-bot` and has its own network and volumes, so it can run beside other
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

CI (GitHub Actions) runs lint, typecheck, unit tests, the build and a production-dependency audit; the integration
suite; and a Docker smoke test (migrations from the production image, idempotency, a clear error without Discord
credentials).

`scripts/` holds one-off maintenance tools, run with `npx tsx scripts/<name>.ts`.

## Known issues

Pinned by tests marked `it.fails`, which get flipped as fixes land.

- Entity extraction is an n-gram heuristic that drops CamelCase names such as "WebAssembly", and topic matching is
  keyword-based (M3).

## Roadmap

1. **M0, hygiene**: CI, lint, tests, Docker, accurate docs *(done)*
2. **M1, foundation**: validated config, real migrations, tested source adapters (HN fixed; Lobsters, dev.to and RSS added; Reddit removed), integration tests, BullMQ 6 *(done)*
3. **M2, pipeline correctness**: topics as a relation, working dedupe, refreshable jobs, scheduled rescoring, derived graph *(done)*
4. **M3, intelligence**: LLM entity extraction and summaries (cached per item, monthly cost cap), pgvector embeddings for topic matching and clustering
5. **M4, Discord UX**: clustered digests, `/ask` with citations, `/follow` subscriptions, rate limits
6. **M5, ship**: self-hosted deployment, monitoring, demo

## Invite

[Invite the bot to your server](https://discord.com/oauth2/authorize?client_id=1411792098641842246)

## License

[MIT](LICENSE)
