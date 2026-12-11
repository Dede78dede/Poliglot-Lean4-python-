# Polyglot Code Studio — Multi-Stage Non-Root Node 22 Production Container

FROM node:22-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build && npm run build:server

FROM node:22-slim AS prod-deps

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-slim AS runner

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1001 polyglot \
    && useradd --system --uid 1001 --gid polyglot --home-dir /home/polyglot --create-home polyglot \
    && mkdir -p /app/data /app/.collab-workspace /workspace/projects \
    && chown -R polyglot:polyglot /app /workspace

COPY --from=prod-deps --chown=polyglot:polyglot /app/node_modules ./node_modules
COPY --from=builder --chown=polyglot:polyglot /app/package.json ./package.json
COPY --from=builder --chown=polyglot:polyglot /app/dist ./dist
COPY --from=builder --chown=polyglot:polyglot /app/dist-server ./dist-server

USER polyglot

EXPOSE 3000
ENV NODE_ENV=production
ENV PORT=3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "dist-server/server.mjs"]
