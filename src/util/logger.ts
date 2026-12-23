// src/util/logger.ts
import { join } from "node:path";
import pino, { type TransportTargetOptions } from "pino";
import { env } from "../config/env.js";

function targets(): TransportTargetOptions[] {
  const out: TransportTargetOptions[] = [
    env.NODE_ENV === "development"
      ? // pino-pretty is a devDependency: only used outside production.
        { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:standard" } }
      : { target: "pino/file", options: { destination: 1 } }, // stdout
  ];
  if (env.LOG_DIR) {
    out.push({
      target: "pino-roll",
      options: {
        file: join(env.LOG_DIR, "bot"),
        extension: ".log",
        frequency: "daily",
        dateFormat: "yyyy-MM-dd",
        limit: { count: env.LOG_KEEP_FILES },
        mkdir: true,
      },
    });
  }
  return out;
}

function create() {
  if (env.NODE_ENV === "test" || (env.NODE_ENV === "production" && !env.LOG_DIR)) {
    return pino({ level: env.LOG_LEVEL }); // plain stdout, no worker thread
  }
  const transport = pino.transport({ targets: targets().map((t) => ({ level: env.LOG_LEVEL, ...t })) });
  // A logging failure (e.g. an unwritable LOG_DIR) must not take the bot down.
  transport.on("error", (err: Error) => console.error("[logger] transport error:", err.message));
  return pino({ level: env.LOG_LEVEL }, transport);
}

export const log = create();

/** Wait until buffered log lines are written. Call before process.exit(). */
export function flushLogs(): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, 2000); // never block shutdown on logging
    log.flush(() => {
      clearTimeout(t);
      resolve();
    });
  });
}
