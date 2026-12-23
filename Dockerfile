# syntax=docker/dockerfile:1

# ---- build: compile TypeScript ----
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY scripts/copy-assets.mjs scripts/
COPY src ./src
RUN npm run build

# ---- runtime: production deps + compiled output only ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
# The slim image has no fonts: without them node-canvas draws graph labels as empty boxes.
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# onnxruntime ships GPU providers and binaries for every platform; the bot runs on the CPU
# of this one. Keep only the Linux CPU builds, and drop the browser runtime.
RUN npm ci --omit=dev && npm cache clean --force \
 && ort=node_modules/onnxruntime-node/bin/napi-v6 \
 && find "$ort" -mindepth 1 -maxdepth 1 ! -name linux -exec rm -rf {} + \
 && rm -f "$ort"/linux/*/libonnxruntime_providers_cuda.so "$ort"/linux/*/libonnxruntime_providers_tensorrt.so \
 && rm -rf node_modules/onnxruntime-web
COPY --from=build /app/dist ./dist
# Ship the embedding model (all-MiniLM-L6-v2, ~23 MB) so the bot never downloads it at runtime.
ENV EMBED_CACHE_DIR=/app/models EMBED_ALLOW_DOWNLOAD=false
RUN EMBED_ALLOW_DOWNLOAD=true PG_URL=postgres://build@localhost/build REDIS_URL=redis://localhost:6379 \
    node dist/embed/warmup.js
# Log directory; docker-compose mounts a volume here (it inherits this ownership).
RUN mkdir -p /var/log/knowledge-bot && chown node:node /var/log/knowledge-bot
USER node
CMD ["node", "dist/bot/index.js"]
