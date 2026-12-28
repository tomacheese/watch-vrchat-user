FROM ghcr.io/pnpm/pnpm:12.31.0-alpine AS pnpm

FROM node:26.15.1-alpine AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME/bin:$PATH"

COPY --from=pnpm /opt/pnpm /opt/pnpm
RUN ln -s /opt/pnpm/pnpm /usr/local/bin/pnpm

WORKDIR /app

COPY pnpm-lock.yaml package.json pnpm-workspace.yaml ./

FROM base AS prod-deps

RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --prod && \
  pnpm install --prod --frozen-lockfile --offline

FROM base AS builder

RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch

COPY tsconfig.json tsconfig.build.json ./
COPY src src

RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --offline && \
  pnpm run build

FROM node:26.15.1-alpine AS runner

# hadolint ignore=DL3018
RUN apk update && \
  apk upgrade && \
  apk add --update --no-cache tzdata curl && \
  cp /usr/share/zoneinfo/Asia/Tokyo /etc/localtime && \
  echo "Asia/Tokyo" > /etc/timezone && \
  apk del tzdata

WORKDIR /app

# The runner has no pnpm, TypeScript or sources: only production dependencies (already patched) and the compiled output
COPY package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

# Point the data paths at /data via environment variables
ENV COOKIE_FILE_PATH=/data/vrchat-cookies.json
ENV STATE_FILE_PATH=/data/friend-states.json
ENV WORLD_CACHE_FILE_PATH=/data/world-cache.json
ENV OWNER_CACHE_FILE_PATH=/data/owner-cache.json
ENV CONFIG_PATH=/data/config.yaml

VOLUME ["/data"]

ENV NODE_ENV=production

# Exec form so that Node is PID 1 and receives SIGTERM for graceful shutdown
ENTRYPOINT [ "node", "dist/main.js" ]
