import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import { createDashboard, basicAuth } from "../../src/dashboard/app.js";
import { closeQueues, closeRedis } from "../../src/queue/client.js";

let server: Server;
let base = "";
let authServer: Server;
let authBase = "";

beforeAll(async () => {
  server = createDashboard().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const app = express().use(basicAuth("s3cret")).get("/", (_q, res) => {
    res.send("in");
  });
  authServer = app.listen(0);
  await new Promise((r) => authServer.once("listening", r));
  authBase = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  authServer.close();
  await closeQueues();
  await closeRedis();
});

describe("queue dashboard", () => {
  it("serves the board and lists every queue", async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("knowledge-bot");
    const queues = (await (await fetch(`${base}/api/queues`)).json()) as { queues: Array<{ name: string }> };
    expect(queues.queues.map((q) => q.name).sort()).toEqual(["build_graph", "digest_post", "enrich", "ingest", "maintenance"]);
  });

  it("asks for the password when one is set", async () => {
    expect((await fetch(authBase)).status).toBe(401);
    const bad = Buffer.from("admin:nope").toString("base64");
    expect((await fetch(authBase, { headers: { authorization: `Basic ${bad}` } })).status).toBe(401);
    const good = Buffer.from("admin:s3cret").toString("base64");
    const res = await fetch(authBase, { headers: { authorization: `Basic ${good}` } });
    expect(res.status).toBe(200);
  });
});
