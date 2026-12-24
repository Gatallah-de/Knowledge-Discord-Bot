# Deploying on a Linux host

The bot runs as its own Docker Compose project (`knowledge-bot`): its own network, volumes and container names, so
it sits beside other stacks such as Curio without touching them. It publishes no public ports. Postgres and Redis
are bound to `127.0.0.1` on `55432` and `56379` for local tools only; Discord bots make outbound connections only.

| Service | What it does | Data |
|---|---|---|
| `postgres` | Postgres 16 with pgvector | volume `knowledge-bot_pgdata` |
| `redis` | Queues, job schedulers (`/follow` posts, rescoring), rate limits | volume `knowledge-bot_redisdata` (append-only file) |
| `bot` | Discord bot and all workers; applies migrations on start; healthy while Discord and every worker run | logs in volume `knowledge-bot_botlogs` |
| `dashboard` | Queue dashboard (bull-board) on `127.0.0.1:53000` (`KB_DASHBOARD_PORT`) | – |
| `backup` | Daily `pg_dump`, kept for 14 days | host directory `./backups` |

Every service has `restart: unless-stopped`: they come back after a crash or a reboot, as long as the Docker
service starts on boot (`systemctl is-enabled docker`).

## 1. Create the Discord application

In the [Discord Developer Portal](https://discord.com/developers/applications):

1. **New Application**, or open the existing one. On **General Information**, copy the **Application ID**: that's
   `DISCORD_APP_ID`.
2. **Bot** tab:
   - **Reset Token**, then copy it: that's `DISCORD_TOKEN`. It's shown once; treat it like a password.
   - Turn **Public Bot** off if only you should be able to add it.
   - **Privileged Gateway Intents:** leave all three off. The bot only uses the `Guilds` intent.
3. **Installation** tab (or **OAuth2 → URL Generator**):
   - Scopes: `bot` and `applications.commands`.
   - Bot permissions: View Channels, Send Messages, Embed Links, Attach Files.
   - Open the generated URL and add the bot to your server.
4. In Discord, turn on **User Settings → Advanced → Developer Mode**. Then:
   - Right-click your server → **Copy Server ID**: that's `DEV_GUILD_ID`. Commands registered to one server appear
     at once; without it they register globally, which can take up to an hour.
5. Who may use `/follow` is set in Discord, not in `.env`: by default members with **Manage Channels**. To change
   it, open **Server Settings → Integrations →** the bot **→ /follow** and allow or deny roles and channels.

## 2. Install

```bash
git clone https://github.com/Gatallah-de/Knowledge-Discord-Bot.git ~/knowledge-bot
cd ~/knowledge-bot
cp .env.example .env && chmod 600 .env
mkdir -p backups        # create it as your user, so the backup service can write to it
```

Edit `.env`:

| Variable | Value |
|---|---|
| `DISCORD_TOKEN` | the bot token from step 1 |
| `DISCORD_APP_ID` | the Application ID |
| `DEV_GUILD_ID` | your server ID |
| `POSTGRES_PASSWORD` | a long random value: `openssl rand -hex 24`. Only takes effect when the database volume is first created |
| `KB_BACKUP_UID`, `KB_BACKUP_GID` | the output of `id -u` and `id -g`, so dumps belong to you |
| `GITHUB_TOKEN` | optional: a fine-grained token with no permissions. It raises GitHub search from 10 to 30 requests a minute |
| `ANTHROPIC_API_KEY` | optional: a Claude API key for summaries, typed entities and topic relevance. Without it the bot uses its heuristic extractor |
| `LLM_MONTHLY_BUDGET_USD` | the hard monthly cap enforced in code (default 5). Set a spending limit in the Claude Console as well |

Leave `PG_URL`, `REDIS_URL`, `NODE_ENV` and `LOG_DIR` as they are: Compose sets them for the bot container. Everything else has
working defaults (see the comments in `.env.example`).

## 3. Start

```bash
docker compose up -d --build
docker compose ps                 # all five services up; postgres, redis, bot and dashboard "healthy"
docker compose logs -f bot        # "migrations complete", "[commands] Registered 8 command(s)", "bot ready"
```

Then try `/sources` and `/digest topic:rust` in your server.

## Day to day

**Update to the latest version**

```bash
cd ~/knowledge-bot && git pull && docker compose up -d --build
```

Migrations run automatically when the bot starts.

**Health.** `docker compose ps` shows each service's health; the bot turns "unhealthy" when it has lost Discord or
a worker stopped, for 90 seconds. `/status` in Discord shows queues, stories and Claude spend.

**Queue dashboard.** It only listens on the host itself. From another computer, tunnel to it:

```bash
ssh -L 53000:127.0.0.1:53000 <user>@<host>      # then open http://localhost:53000
```

Set `DASHBOARD_PASSWORD` in `.env` to add a password prompt as well. Retrying or removing jobs works from there.

**Logs.** `docker compose logs bot` shows recent output (Docker keeps 3 × 10 MB). The full history is in the log
volume, one file a day for 14 days (`LOG_KEEP_FILES`):

```bash
docker compose exec bot ls /var/log/knowledge-bot
docker compose exec bot sh -c 'tail -f /var/log/knowledge-bot/bot.*.log'
```

**Backups.** The `backup` service dumps the database every day at 03:00 UTC (`KB_BACKUP_HOUR`) into `./backups`, and
deletes dumps older than 14 days (`KB_BACKUP_KEEP_DAYS`). It also makes one when it starts if the newest dump is more
than a day old. Each dump is checked with `pg_restore --list` before it's kept.

```bash
ls -lh backups/                                     # the dumps
docker compose run --rm backup --once               # a backup right now
docker compose logs backup                          # what it did
```

Copy `backups/` somewhere off the laptop from time to time (another disk, a NAS). A backup on the same disk doesn't
survive the disk.

**Restore** (replaces the current data):

```bash
docker compose stop bot
docker compose exec -T postgres pg_restore -U postgres -d knowbot --clean --if-exists --no-owner \
  < backups/knowbot-YYYYMMDD-HHMMSS.dump
docker compose start bot
```

**Stop or remove**

```bash
docker compose down          # stop; keeps all data
docker compose down -v       # stop and DELETE the database, Redis and log volumes (backups/ stays)
```

## Demo site

`scripts/publish-site.sh` builds a static page from the live data (today's digests, the top-entities
chart, trends and the network for each topic in `SITE_TOPICS`, default `react,germany,ai`) inside the
running bot container, and force-pushes only the generated files (`index.html`, `img/*.png`,
`.nojekyll`) as a single commit to the `gh-pages` branch. GitHub Pages serves that branch at
https://gatallah-de.github.io/Knowledge-Discord-Bot/. Nothing outside the laptop reaches the database.

One-time setup on the laptop:

```bash
ssh-keygen -t ed25519 -N "" -C "knowledge-bot pages" -f ~/.ssh/knowledge-bot-pages
# add ~/.ssh/knowledge-bot-pages.pub as a deploy key with write access:
gh repo deploy-key add ~/.ssh/knowledge-bot-pages.pub --allow-write --title "knowledge-bot pages (laptop)"
~/knowledge-bot/scripts/publish-site.sh          # first build creates gh-pages
# then Settings → Pages → Deploy from a branch → gh-pages, / (root)
( crontab -l 2>/dev/null; echo '30 6 * * * $HOME/knowledge-bot/scripts/publish-site.sh >> $HOME/knowledge-bot/site.log 2>&1' ) | crontab -
```

The script refuses to publish if the build produced any other file. A deploy key with write access
can push to every branch of the repository, so keep it on the laptop only; protecting `main` with a
branch rule stops it from touching code. A build takes a few minutes: each topic is fetched and
Claude judges its new items first, as `/digest` does. Adding a topic adds its analysis cost
(about $0.01 a day for a busy one).

## Commands show up twice

The bot registers its commands to one server when `DEV_GUILD_ID` is set, and globally when it isn't. If both sets
exist (for example, global ones left over from an earlier version), Discord lists every command twice. Global
commands are never removed automatically, so clear them once from inside the bot container. The token is read from
the container's environment and never printed; guild commands are not touched:

```bash
docker compose exec -T bot node --input-type=module -e '
import { REST, Routes } from "discord.js";
const { DISCORD_TOKEN: t, DISCORD_APP_ID: app, DEV_GUILD_ID: guild } = process.env;
const rest = new REST().setToken(t);
const names = (l) => l.map((c) => c.name).sort().join(", ") || "(none)";
await rest.put(Routes.applicationCommands(app), { body: [] });
console.log("global:", names(await rest.get(Routes.applicationCommands(app))));
if (guild) console.log("guild: ", names(await rest.get(Routes.applicationGuildCommands(app, guild))));
'
```

Expect `global: (none)` and the eight commands under `guild:`. The Discord client may need a restart (Ctrl+R) to
drop the old entries. If you later remove `DEV_GUILD_ID` to go global, clear the guild commands the same way, with
`Routes.applicationGuildCommands(app, guild)` in the `put`.

## Running on a laptop

- If the lid closes and the laptop sleeps, the bot goes offline until it wakes. To keep it running with the lid
  closed, set `HandleLidSwitch=ignore` (and `HandleLidSwitchExternalPower=ignore`) in `/etc/systemd/logind.conf`,
  then run `sudo systemctl restart systemd-logind`.
- `/follow` hours are UTC. A post that falls due while the laptop is asleep or off stays queued and is sent as soon
  as the bot is back.
