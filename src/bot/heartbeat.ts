// src/bot/heartbeat.ts: liveness for Docker's healthcheck.
//
// While the Discord client is ready and every worker is running, the bot touches a file every
// 30 s; dist/bot/healthcheck.js reports unhealthy once the file is older than 90 s.
import { writeFileSync } from "node:fs";
import type { Client } from "discord.js";
import type { Worker } from "bullmq";

export const HEARTBEAT_FILE = process.env.HEARTBEAT_FILE ?? "/tmp/knowledge-bot.heartbeat";
export const HEARTBEAT_MAX_AGE_MS = 90_000;

export function isAlive(client: Pick<Client, "isReady">, workers: Array<Pick<Worker, "isRunning">>): boolean {
  return client.isReady() && workers.every((w) => w.isRunning());
}

export function startHeartbeat(client: Pick<Client, "isReady">, workers: Array<Pick<Worker, "isRunning">>, file = HEARTBEAT_FILE) {
  const beat = () => {
    if (isAlive(client, workers)) writeFileSync(file, String(Date.now()));
  };
  beat();
  const t = setInterval(beat, 30_000);
  t.unref();
  return () => clearInterval(t);
}

/** Healthy if the heartbeat is recent. */
export function heartbeatFresh(contents: string | null, now = Date.now(), maxAgeMs = HEARTBEAT_MAX_AGE_MS): boolean {
  const t = Number(contents);
  return Number.isFinite(t) && t > 0 && now - t <= maxAgeMs;
}
