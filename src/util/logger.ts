// src/util/logger.ts
import pino from "pino";
import { env } from "../config/env.js";

export const log = pino({
  level: env.LOG_LEVEL,
  // pino-pretty is a devDependency: only use it outside production.
  transport:
    env.NODE_ENV === "development"
      ? { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:standard" } }
      : undefined,
});
