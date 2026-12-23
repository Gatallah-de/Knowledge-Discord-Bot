// src/bot/index.ts
import "dotenv/config";
import {
  Client,
  GatewayIntentBits,
  Events,
  Interaction,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";

import { env, discordEnv } from "../config/env.js";
import { pool, closePool } from "../db/pg.js";
import { runMigrations } from "../db/migrate.js";
import { closeQueueEvents, closeQueues, closeRedis } from "../queue/client.js";
import { startWorkers, stopWorkers } from "../workers/index.js";
import { syncMaintenanceSchedules } from "../workers/maintenanceWorker.js";
import { registerCommands, handlers } from "./commands/register.js";
import { flushLogs, log } from "../util/logger.js";

// Digest helpers
import { renderDigestEmbed } from "./commands/digest.js";
import { findTopItemsPaged } from "../db/items.js";

const PAGE_SIZE = 6 as const;
type WindowKey = "24h" | "7d" | "30d";

/* ====================================================================== */
/* Utilities                                                              */
/* ====================================================================== */

const enc = (s: string) => encodeURIComponent(s ?? "");
const dec = (s: string | undefined) => decodeURIComponent(s ?? "");

// Always-unique IDs for buttons to avoid Discord duplicate custom_id errors.
// We suffix the IDs with a short nonce when the button is disabled, because
// Discord validates uniqueness across components in the *payload*, not just logic.
const nonce = () => Math.random().toString(36).slice(2, 7);

function makeRefreshId(topic: string, sources: string[], window: WindowKey) {
  // digest:refresh:<topicEnc>:<sourcesCsvEnc>:<window>
  const srcCsv = sources.join(",");
  return `digest:refresh:${enc(topic)}:${enc(srcCsv)}:${window}`;
}
function makePageId(
  topic: string,
  sources: string[],
  window: WindowKey,
  offset: number,
  uniqueSuffix?: string, // used when we need a guaranteed-unique id even if disabled
) {
  // digest:page:<topicEnc>:<sourcesCsvEnc>:<window>:<offset>[:nonce]
  const srcCsv = sources.join(",");
  const base = `digest:page:${enc(topic)}:${enc(srcCsv)}:${window}:${offset}`;
  return uniqueSuffix ? `${base}:${uniqueSuffix}` : base;
}

/**
 * Build the Prev/Next + Refresh row.
 * - Prev disabled when offset=0.
 * - Next disabled when we’re on/after the last page.
 * - When disabled, we still give each button a unique custom_id by adding a nonce suffix
 *   so the entire row never repeats IDs (prevents COMPONENT_CUSTOM_ID_DUPLICATED).
 */
function buildNavRow(
  topic: string,
  sources: string[],
  window: WindowKey,
  offset: number,
  total: number,
) {
  const prevOffset = Math.max(0, offset - PAGE_SIZE);
  const nextOffset = offset + PAGE_SIZE;

  const hasPrev = offset > 0;
  const hasNext = nextOffset < total;

  const prevId = makePageId(topic, sources, window, prevOffset, hasPrev ? undefined : nonce());
  const refreshId = makeRefreshId(topic, sources, window);
  const nextId = makePageId(topic, sources, window, hasNext ? nextOffset : offset, hasNext ? undefined : nonce());

  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(prevId)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("◀ Prev")
      .setDisabled(!hasPrev),
    new ButtonBuilder()
      .setCustomId(refreshId)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Refresh"),
    new ButtonBuilder()
      .setCustomId(nextId)
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Next ▶")
      .setDisabled(!hasNext),
  );
}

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

  // 4) Register slash commands
  await registerCommands();

  // 3) Discord client
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, () => {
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
      if ("isButton" in i && typeof i.isButton === "function" && i.isButton()) {
        const [ns, kind, t, srcCsv, rawWindow, rawOffset /*, maybeNonce*/] = (i as any).customId.split(":");
        if (ns !== "digest") return;

        const topic = dec(t);
        const sources = dec(srcCsv).split(",").filter(Boolean);
        const window = ((rawWindow || "24h") as WindowKey) ?? "24h";

        if (kind === "refresh") {
          try {
            const offset = 0; // reset to first page on refresh
            const { total } = await findTopItemsPaged(topic, PAGE_SIZE, offset, sources, window);
            const embed = await renderDigestEmbed(topic, sources, window, PAGE_SIZE, offset);
            const row = buildNavRow(topic, sources, window, offset, total);
            await (i as any).update({ embeds: [embed], components: [row] });
          } catch (err: any) {
            const msg = err?.message || "Failed to refresh digest.";
            log.error({ err: msg, stack: err?.stack }, "digest refresh error");
            await safeReply(i as any, { content: msg, flags: MessageFlags.Ephemeral });
          }
          return;
        }

        if (kind === "page") {
          try {
            const offset = Math.max(0, parseInt(rawOffset || "0", 10) || 0);
            const { total } = await findTopItemsPaged(topic, PAGE_SIZE, offset, sources, window);
            const embed = await renderDigestEmbed(topic, sources, window, PAGE_SIZE, offset);
            const row = buildNavRow(topic, sources, window, offset, total);
            await (i as any).update({ embeds: [embed], components: [row] });
          } catch (err: any) {
            const msg = err?.message || "Failed to change page.";
            log.error({ err: msg, stack: err?.stack }, "digest page error");
            await safeReply(i as any, { content: msg, flags: MessageFlags.Ephemeral });
          }
          return;
        }

        await safeReply(i as any, {
          content: `Unknown action: \`${kind}\``,
          flags: MessageFlags.Ephemeral,
        });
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
