import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["test/unit/**/*.test.ts"],
          environment: "node",
          // Config is validated at import; unit tests never connect to these.
          env: {
            NODE_ENV: "test",
            LOG_LEVEL: "silent",
            ANTHROPIC_API_KEY: "", // tests never use a real key: Claude responses are replayed
            EMBED_PROVIDER: "hash",
            PG_URL: "postgres://unit:unit@127.0.0.1:1/unit",
            REDIS_URL: "redis://127.0.0.1:1",
          },
        },
      },
      {
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          environment: "node",
          // Starts Postgres and Redis containers once and exports their URLs to the env.
          globalSetup: ["test/integration/globalSetup.ts"],
          setupFiles: ["test/integration/setupEnv.ts"],
          env: { NODE_ENV: "test", LOG_LEVEL: "silent", ANTHROPIC_API_KEY: "", EMBED_PROVIDER: "hash" },
          // Tests share one database and queue namespace: run files one at a time.
          fileParallelism: false,
          testTimeout: 60_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
