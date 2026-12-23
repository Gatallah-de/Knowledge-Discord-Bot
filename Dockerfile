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
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# Log directory; docker-compose mounts a volume here (it inherits this ownership).
RUN mkdir -p /var/log/knowledge-bot && chown node:node /var/log/knowledge-bot
USER node
CMD ["node", "dist/bot/index.js"]
