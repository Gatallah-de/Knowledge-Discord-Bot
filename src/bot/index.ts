// src/bot/index.ts
import "dotenv/config";
import {
  Client,
  GatewayIntentBits,
  Events,
  Interaction,
  MessageFlags,
} from "discord.js";

import { env, discordEnv } from "../config/env.js";
import { pool, closePool } from "../db/pg.js";
import { runMigrations } from "../db/migrate.js";
import { closeQueueEvents, closeQueues, closeRedis } from "../queue/client.js";
import { startWorkers, stopWorkers } from "../workers/index.js";
import { syncMaintenanceSchedules } from "../workers/maintenanceWorker.js";
import { syncFollowSchedules } from "../core/subscriptions.js";
import { registerCommands, handlers } from "./commands/register.js";
import { flushLogs, log } from "../util/logger.js";
import { startHeartbeat } from "./heartbeat.js";

import { handleButton as handleDigestButton } from "./commands/digest.js";

/* ====================================================================== */
/* Utilities                                                              */
/* ====================================================================== */

async function safeReply(
  i: Interaction & { isRepliable(): boolean },
  payload: { content?: string; embeds?: any[]; components?: any[]; flags?: MessageFlags },
) {
  if (!i.isRepliable()) return;
  try {
    if ((i as any).deferred || (i as any).replied) {
      await (i as any).followUp(payload);
    } else {
      await (i as any).reply(payload);
    }
  } catch {
    // swallow to avoid cascading failures
  }
}

/* ====================================================================== */
/* Main                                                                   */
/* ====================================================================== */

async function main() {
  // 1) Fail fast on missing Discord credentials, before touching anything else
  const discord = discordEnv();

  // 2) DB schema
  const migrations = await runMigrations(pool, { log: (m) => log.info(m) });
  log.info(migrations, "migrations complete");

  // 3) Pipeline workers run in-process
  const workers = startWorkers();
  await syncMaintenanceSchedules();
  log.info(await syncFollowSchedules(), "follow schedules synced");

  // 4) Register slash commands
  await registerCommands();

  // 3) Discord client
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, () => {
    startHeartbeat(client, workers);
    log.info(
      {
        user: client.user?.tag,
        guilds: client.guilds.cache.size,
        node: process.version,
        env: env.NODE_ENV,
      },
      "bot ready",
    );
  });

  client.on(Events.InteractionCreate, async (i: Interaction) => {
    try {
      /* ------------------------------ Autocomplete ------------------------------ */
      if ("isAutocomplete" in i && typeof i.isAutocomplete === "function" && i.isAutocomplete()) {
        const cmd = handlers[(i as any).commandName as keyof typeof handlers];
        if (cmd?.autocomplete) {
          await cmd.autocomplete(i as any);
        } else {
          await (i as any).respond([]).catch(() => {});
        }
        return;
      }

      /* ----------------------------- Slash Commands ----------------------------- */
      if ("isChatInputCommand" in i && typeof i.isChatInputCommand === "function" && i.isChatInputCommand()) {
        const cmd = handlers[(i as any).commandName as keyof typeof handlers];
        if (!cmd) {
          await safeReply(i as any, { content: `Unknown command: \`${(i as any).commandName}\``, flags: MessageFlags.Ephemeral });
          return;
        }
        await cmd.execute(i as any);
        return;
      }

      /* -------------------------------- Buttons -------------------------------- */
      if (i.isButton()) {
        if (i.customId.startsWith("digest:")) await handleDigestButton(i);
        // 👍/👎 rows on digests posted before voting was removed: say so instead of failing.
        else if (i.customId.startsWith("vote:"))
          await i.reply({ content: "Voting has been removed. Use Prev, Next or Refresh to see this digest without the vote buttons.", flags: MessageFlags.Ephemeral });
        return;
      }
    } catch (err: any) {
      const msg = err?.message || "Unhandled error while processing interaction.";
      log.error({ err: msg, stack: err?.stack }, "interaction error");
      await safeReply(i as any, { content: `⚠️ ${msg}`, flags: MessageFlags.Ephemeral });
    }
  });

  /* --------------------------- Graceful shutdown --------------------------- */
  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutdown");
    const step = async (name: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (err) {
        log.warn({ err, step: name }, "shutdown step failed");
      }
    };
    await step("discord", () => client.destroy());
    await step("workers", () => stopWorkers(workers));
    await step("queues", async () => {
      await closeQueueEvents();
      await closeQueues();
      await closeRedis();
    });
    await step("postgres", closePool);
    await flushLogs();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // 5) Safety nets
  process.on("unhandledRejection", (reason) => {
    log.error({ reason }, "unhandledRejection");
  });
  process.on("uncaughtException", (error) => {
    log.error({ error }, "uncaughtException");
  });

  // 6) Login last
  await client.login(discord.DISCORD_TOKEN);
}

main().catch((err) => {
  log.fatal({ err }, err?.name === "ConfigError" ? err.message : "fatal");
  closePool()
    .catch(() => undefined)
    .then(flushLogs)
    .finally(() => process.exit(1));
});
