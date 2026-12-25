# syntax=docker/dockerfile:1

# ---- Build stage -----------------------------------------------------------
FROM node:22-slim AS builder
WORKDIR /app

# Dependencies (with dev deps for the build)
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

# PostgreSQL is the only supported runtime database; database client tools
# are not bundled in the app image. Run backup/restore from a host with
# PostgreSQL 17+ client tools (or `docker compose exec postgres ...`).
COPY prisma ./prisma
COPY . .
RUN npx prisma generate && npm run build

# Prune dev dependencies for the runtime image
RUN npm prune --omit=dev

# ---- Runtime stage ----------------------------------------------------------
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Non-root user; only the needed files
RUN apt-get update -qq && apt-get install -y --no-install-recommends openssl curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -r nova && useradd -r -g nova nova

COPY --from=builder --chown=nova:nova /app/node_modules ./node_modules
COPY --from=builder --chown=nova:nova /app/.next ./.next
COPY --from=builder --chown=nova:nova /app/public ./public
COPY --from=builder --chown=nova:nova /app/prisma ./prisma
COPY --from=builder --chown=nova:nova /app/server.js ./server.js
COPY --from=builder --chown=nova:nova /app/server ./server
COPY --from=builder --chown=nova:nova /app/scripts ./scripts
COPY --from=builder --chown=nova:nova /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=nova:nova /app/package.json ./package.json

RUN mkdir -p /app/data/uploads && chown -R nova:nova /app/data
USER nova

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

CMD ["node", "server.js"]
