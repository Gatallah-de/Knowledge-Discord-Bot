// src/dashboard/app.ts: queue dashboard (bull-board), run as its own Compose service.
//
// Compose publishes it on 127.0.0.1 only; reach it from another machine through an SSH tunnel
// (docs/DEPLOY.md). DASHBOARD_PASSWORD, if set, adds HTTP basic auth on top.
import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import { env } from "../config/env.js";
import { getQueue } from "../queue/client.js";
import { JOBS } from "../queue/jobs.js";

export function basicAuth(password: string) {
  const expected = Buffer.from(password);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    const given = header.startsWith("Basic ") ? Buffer.from(header.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
    const ok = given.length === password.length && timingSafeEqual(Buffer.from(given), expected);
    if (ok) return next();
    res.set("WWW-Authenticate", 'Basic realm="knowledge-bot queues"').status(401).send("Authentication required");
  };
}

export function createDashboard(): express.Express {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath("/");
  createBullBoard({
    queues: Object.values(JOBS).map((name) => new BullMQAdapter(getQueue(name))),
    serverAdapter,
    options: { uiConfig: { boardTitle: "knowledge-bot" } },
  });
  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", (_req, res) => {
    res.type("text").send("ok");
  });
  if (env.DASHBOARD_PASSWORD) app.use(basicAuth(env.DASHBOARD_PASSWORD));
  app.use("/", serverAdapter.getRouter());
  return app;
}

