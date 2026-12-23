// Starts throwaway Postgres + Redis containers for the integration project.
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    pgUrl: string;
    redisUrl: string;
  }
}

// Same images as docker-compose.yml.
const PG_IMAGE = "pgvector/pgvector:pg16";
const REDIS_IMAGE = "redis:7";

export default async function setup(project: TestProject) {
  const [pg, redis]: [StartedPostgreSqlContainer, StartedRedisContainer] = await Promise.all([
    new PostgreSqlContainer(PG_IMAGE).withDatabase("knowbot").start(),
    new RedisContainer(REDIS_IMAGE).start(),
  ]);
  project.provide("pgUrl", pg.getConnectionUri());
  project.provide("redisUrl", redis.getConnectionUrl());
  return async () => {
    await Promise.all([pg.stop(), redis.stop()]);
  };
}
