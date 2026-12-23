// Runs in each test worker before the test file imports app modules (config is read at import).
import { inject } from "vitest";

process.env.PG_URL = inject("pgUrl");
process.env.REDIS_URL = inject("redisUrl");
