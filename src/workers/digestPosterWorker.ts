// src/workers/digestPosterWorker.ts: posts a followed topic's digest to its channel.
//
// Runs from the "follow-<id>" job schedulers (src/core/subscriptions.ts). Posts as the bot
// through Discord's REST API, with the same stories, summaries and buttons as /digest.
import { REST } from "@discordjs/rest";
import { Routes, type RESTPostAPIChannelMessageJSONBody } from "discord-api-types/v10";
import { DiscordAPIError } from "discord.js";
import { UnrecoverableError } from "bullmq";
import { discordEnv } from "../config/env.js";
import { pool } from "../db/pg.js";
import { makeWorker } from "../queue/client.js";
import { JOBS, type DigestPostJob } from "../queue/jobs.js";
import { getSubscription, removeSubscription } from "../core/subscriptions.js";
import { buildDigest } from "../bot/digestView.js";
import { log } from "../util/logger.js";

export type ChannelPoster = (channelId: string, body: RESTPostAPIChannelMessageJSONBody) => Promise<void>;

let poster: ChannelPoster | undefined;

/** Tests: capture posts instead of calling Discord. */
export function setChannelPoster(p: ChannelPoster | undefined): void {
  poster = p;
}

function defaultPoster(): ChannelPoster {
  const rest = new REST({ version: "10" }).setToken(discordEnv().DISCORD_TOKEN);
  return async (channelId, body) => {
    await rest.post(Routes.channelMessages(channelId), { body });
  };
}

// Discord error codes: https://discord.com/developers/docs/topics/opcodes-and-status-codes
const UNKNOWN_CHANNEL = 10003;
const NO_ACCESS = new Set([50001, 50013]); // Missing Access, Missing Permissions

export type PostResult = { status: "posted"; stories: number } | { status: "skipped"; reason: "missing" | "empty" | "channel_gone" };

export async function postFollowDigest(subscriptionId: string): Promise<PostResult> {
  const sub = await getSubscription(subscriptionId);
  if (!sub) return { status: "skipped", reason: "missing" };

  const d = await buildDigest({ topic: sub.topic, sources: [], window: "24h", page: 0 }, { title: `Daily digest: ${sub.topic}` });
  if (d.stories === 0) {
    log.info({ subscriptionId, topic: sub.topic }, "follow:nothing_new");
    return { status: "skipped", reason: "empty" };
  }

  poster ??= defaultPoster();
  try {
    await poster(sub.channel_id, { embeds: [d.embed.toJSON()], components: d.components.map((c) => c.toJSON()) });
  } catch (err) {
    if (err instanceof DiscordAPIError && err.code === UNKNOWN_CHANNEL) {
      log.warn({ subscriptionId, channel: sub.channel_id }, "follow:channel_gone, unfollowing");
      await removeSubscription(sub.id);
      return { status: "skipped", reason: "channel_gone" };
    }
    if (err instanceof DiscordAPIError && NO_ACCESS.has(Number(err.code))) {
      throw new UnrecoverableError(`No permission to post in channel ${sub.channel_id}: ${err.message}`);
    }
    throw err;
  }
  await pool.query("UPDATE subscriptions SET last_posted_at = now() WHERE id = $1", [sub.id]);
  log.info({ subscriptionId, topic: sub.topic, stories: d.stories }, "follow:posted");
  return { status: "posted", stories: d.stories };
}

export function startDigestPosterWorker() {
  return makeWorker<DigestPostJob>(JOBS.DIGEST_POST, ({ data }) => postFollowDigest(data.subscriptionId));
}
