// src/bot/rateLimit.ts: per-user command limits and the daily /ask cap, in Redis.
//
// Fixed one-minute windows: simple, and good enough to stop one user from hammering the
// ingest queue or the Claude budget. Fails open if Redis is unavailable (logged).
import { MessageFlags, type ChatInputCommandInteraction } from "discord.js";
import { env } from "../config/env.js";
import { redis } from "../queue/client.js";
import { log } from "../util/logger.js";

export type Hit = { ok: boolean; count: number; retryAfterSec: number };

/** Count one use of `key`; ok while the count within the window stays at or under `limit`. */
export async function hit(key: string, limit: number, windowSec: number): Promise<Hit> {
  const r = redis();
  const [[, count], [, ttl]] = (await r
    .multi()
    .incr(key)
    .expire(key, windowSec, "NX")
    .ttl(key)
    .exec()) as [[null, number], [null, number], [null, number]];
  return { ok: count <= limit, count, retryAfterSec: Math.max(1, ttl) };
}

/** Per-user limit for one command; replies (ephemeral) and returns false when exceeded. */
export async function checkRateLimit(i: ChatInputCommandInteraction, command: string): Promise<boolean> {
  try {
    const h = await hit(`ratelimit:${command}:${i.user.id}`, env.RATE_LIMIT_PER_MINUTE, 60);
    if (h.ok) return true;
    await i.reply({
      content: `Slow down a little: \`/${command}\` is limited to ${env.RATE_LIMIT_PER_MINUTE} uses a minute. Try again in ${h.retryAfterSec}s.`,
      flags: MessageFlags.Ephemeral,
    });
    return false;
  } catch (err) {
    log.warn({ err, command }, "ratelimit:unavailable");
    return true;
  }
}

/** One of today's /ask answers (UTC day, whole bot). False once ASK_DAILY_LIMIT is used up. */
export async function takeDailyAsk(now = new Date()): Promise<boolean> {
  try {
    const h = await hit(`ratelimit:ask-daily:${now.toISOString().slice(0, 10)}`, env.ASK_DAILY_LIMIT, 2 * 86400);
    return h.ok;
  } catch (err) {
    log.warn({ err }, "ratelimit:unavailable");
    return true;
  }
}
