# Knowledge Discord Bot

A TypeScript-powered Discord bot that ingests news/data sources, extracts entities & topics, and provides tools to inspect and visualize them.  

Built with **discord.js v14**, **BullMQ**, **Postgres**, **Redis**, and **graphology**.

---

## 🔧 Commands

All commands are registered as **slash commands**.

- `/entities topic:<topic> [limit]`  
  Show recent items for a topic with extracted entities and topics.  
  - Preview is truncated to fit Discord’s 2000 char limit  
  - Full JSON dump is attached as a `.json` file

- `/graph`  
  Render a graph of entities and relationships as a PNG using ForceAtlas2 layout.

- `/digest`  
  Fetch and summarize the most recent items for a topic.

- `/sources`  
  List or configure the sources being ingested.

- `/inspect`  
  Debug command to inspect raw ingested items.

- `/schedule` (**admin-only**)  
  Manage scheduled jobs (requires Administrator permission or configured admin roles/channels).

---

## 🛠 Architecture

- **Bot (src/bot)**  
  Handles slash command registration and routing. Commands live in `src/bot/commands`.

- **Guards (src/bot/guards)**  
  `admin.ts` implements admin access:  
  ✔ Allowed channels (`ADMIN_CHANNEL_IDS`)  
  ✔ Allowed roles (`ADMIN_ROLE_IDS`)  
  ✔ Administrator permission  

- **Queues & Workers (src/queue, src/workers)**  
  - Redis-backed queues with BullMQ  
  - Shared connection management  
  - `makeWorker()` sets concurrency, error handling, and persists failed jobs into Postgres (`failed_jobs` table)

- **Database**  
  - Postgres stores `items`, `entities`, and job failures  
  - Query examples in `/entities` command (recent items for a topic)

- **Graph Rendering (src/graph/renderImage.ts)**  
  - Graphology + ForceAtlas2 + Louvain community detection  
  - Renders a PNG via node-canvas with color-coded nodes, edges, and labels

---

## 🚀 Quickstart

### 1. Install dependencies
```bash
npm install
````

### 2. Start services

```bash
docker compose up -d postgres redis
```

### 3. Build the project

```bash
npm run build
```

### 4. Register slash commands

```bash
npm run register
```

* Uses `DEV_GUILD_ID` for fast guild registration in dev
* Falls back to global registration (can take up to 1 hour)

### 5. Run the bot

```bash
npm run dev
```

### 6. Run workers

```bash
npm run workers
```

---

## 🔑 Environment Variables

Create `.env` (from `.env.example`):

```ini
DISCORD_TOKEN=your-bot-token
DISCORD_APP_ID=your-app-id
PG_URL=postgres://postgres:postgres@localhost:5432/knowledgebot
REDIS_URL=redis://localhost:6379
NODE_ENV=development

# optional
DEV_GUILD_ID=123456789012345678

# Admin control
ADMIN_ROLE_IDS=123456789012345678,987654321098765432
ADMIN_CHANNEL_IDS=123456789012345678
```

⚠️ Never commit your real `.env`. Only commit `.env.example`.

---

## 📜 Scripts

From `package.json`:

```jsonc
{
  "build": "tsc",
  "dev": "tsx src/bot/index.ts",
  "workers": "node dist/workers/index.js",
  "register": "node dist/bot/commands/register.js"
}
```

---

## 🐞 Troubleshooting

* **`Invalid Form Body: content must be ≤ 2000`**
  → Fixed by chunking or sending full JSON as attachment (`/entities`).

* **Ephemeral replies deprecated**
  → Use `flags: MessageFlags.Ephemeral` instead of `ephemeral: true`.

* **Redis import error (`not constructable`)**
  → Use namespace import with a constructor shim under NodeNext:

  ```ts
  import * as IORedis from "ioredis";
  type Redis = IORedis.Redis;
  const RedisCtor: new (url: string) => Redis = (IORedis as any).default ?? (IORedis as any);
  const client = new RedisCtor(process.env.REDIS_URL!);
  ```

* **Slash commands not appearing**

  * If `DEV_GUILD_ID` is set → available instantly in that guild
  * If not → global registration can take up to 1 hour

---

## 🔒 Security

* Do not commit `.env`
* Rotate leaked tokens immediately in the Discord Developer Portal
* Validate and sanitize user input (topics, URLs) to prevent abuse

---

## Invite Synapse
[Click here to invite Synapse to your server] (https://discord.com/oauth2/authorize?client_id=1411792098641842246)

---

## 📄 License

MIT (unless specified otherwise).
