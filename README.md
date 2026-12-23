# Knowledge Discord Bot

[![CI](https://github.com/Gatallah-de/Knowledge-Discord-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Gatallah-de/Knowledge-Discord-Bot/actions/workflows/ci.yml)

A TypeScript Discord bot that ingests tech news for a topic from several sources, deduplicates and scores
the items, extracts entities, builds an entity co-occurrence graph, and serves it all through slash commands.

Built with **discord.js 14**, **BullMQ** on **Redis**, **PostgreSQL**, and **graphology** + **node-canvas** for graph images.

> **Status: under active rewrite.** This is the M0 (hygiene) state: it builds, lints, tests and runs in Docker,
> but the pipeline still has known bugs (see [Known issues](#known-issues)). They are addressed milestone by milestone.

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
                │                         │            │              │
                └──────── reads ──────────┴── Postgres: items, nodes, edges, failed_jobs
```

- **Sources** (`src/sources`): Hacker News (Algolia), Google News RSS, GitHub search, Reddit, behind one adapter registry.
- **Queues and workers** (`src/queue`, `src/workers`): BullMQ on Redis. The bot process runs all workers in-process.
- **Enrichment**: URL canonicalization, duplicate detection, entity extraction, scoring (recency, engagement, cross-source).
- **Graph** (`src/core/graph.ts`, `src/graph/renderImage.ts`): `MENTIONS` and `CO_OCCURS` edges, rendered to PNG.
- **Schema** (`src/db/schema.sql`): idempotent; applied automatically at startup.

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

**Option B: infrastructure in Docker, bot on the host (hot reload)**

```bash
docker compose up -d postgres redis
npm run dev
```

The compose project is called `knowledge-bot` and has its own network and volumes, so it can run beside other
stacks. Postgres and Redis are published on **127.0.0.1 only**, on ports `55432` and `56379` by default, chosen to
avoid clashing with a local Postgres or Redis. Override them with `KB_PG_PORT` and `KB_REDIS_PORT` in `.env`.
The `bot` container needs no published ports (Discord bots only make outbound connections).

## Configuration

All variables are documented in [`.env.example`](.env.example). Enabled sources and scoring weights live in
[`src/config/sources.yml`](src/config/sources.yml).

## Development

| Script | Purpose |
|---|---|
| `npm run dev` | Run the bot and workers with `tsx` |
| `npm run build` | Compile to `dist/` and copy runtime assets (`schema.sql`, `sources.yml`) |
| `npm start` | Run the compiled build |
| `npm run lint` | ESLint (flat config, typescript-eslint) |
| `npm run typecheck` | Type-check `src/`, `scripts/` and `test/` |
| `npm test` | Unit tests (Vitest) |

CI (GitHub Actions) runs lint, typecheck, tests, the build and a production-dependency audit, then builds the
Docker image and smoke-tests the compose stack (the bot container must migrate the database).

`scripts/` holds one-off maintenance tools, run with `npx tsx scripts/<name>.ts`.

## Known issues

Found in the audit; tests marked `it.fails` document some of them and get flipped as fixes land.

- Hacker News ingestion fails for every item (the fetcher and normalizer don't match).
- Reddit's anonymous API returns 403. Reddit will be replaced by Lobsters, dev.to and generic RSS feeds.
- Google News returns at most 1, 7 or 30 items (the window is passed as the limit).
- Cross-source duplicate detection fails on a unique index, and the enrich worker swallows the error.
- Fixed job IDs mean repeated `/digest` calls for the same topic don't re-ingest.
- Entity extraction is an n-gram heuristic, and topic matching is a substring match.
- `/schedule` can't post: `DIGEST_WEBHOOK_URL` is never read into the config.
- BullMQ 5 pulls in `cron-parser` and `semver` versions with moderate advisories; fixed by the BullMQ 6 upgrade in M1.

## Roadmap

1. **M0, hygiene**: CI, lint, tests, Docker, accurate docs *(this state)*
2. **M1, foundation**: validated config, real migrations, tested source adapters (HN fixed; Lobsters, dev.to and RSS added; Reddit removed), integration tests
3. **M2, pipeline correctness**: topics as a relation, working dedupe, refreshable jobs, incremental graph
4. **M3, intelligence**: LLM entity extraction and summaries (cached per item, monthly cost cap), pgvector embeddings for topic matching and clustering
5. **M4, Discord UX**: clustered digests, `/ask` with citations, `/follow` subscriptions, rate limits
6. **M5, ship**: self-hosted deployment, monitoring, demo

## Invite

[Invite the bot to your server](https://discord.com/oauth2/authorize?client_id=1411792098641842246)

## License

[MIT](LICENSE)
