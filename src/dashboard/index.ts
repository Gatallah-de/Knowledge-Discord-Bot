// src/dashboard/index.ts: entry point of the dashboard service (node dist/dashboard/index.js).
import "dotenv/config";
import { env } from "../config/env.js";
import { closeQueues, closeRedis } from "../queue/client.js";
import { flushLogs, log } from "../util/logger.js";
import { createDashboard } from "./app.js";

const server = createDashboard().listen(env.DASHBOARD_PORT, () => log.info({ port: env.DASHBOARD_PORT }, "dashboard ready"));

const stop = () => {
  server.close();
  void closeQueues()
    .then(closeRedis)
    .then(flushLogs)
    .finally(() => process.exit(0));
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
