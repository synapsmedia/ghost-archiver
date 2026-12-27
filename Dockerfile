# syntax=docker/dockerfile:1.29

ARG NODE_VERSION=24.22.1

FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app
# tini forwards signals to node and reaps the Pagefind child process.
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini \
  && rm -rf /var/lib/apt/lists/*

FROM base AS build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund

FROM base AS runtime
ARG VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="ghost-archiver" \
      org.opencontainers.image.description="Turns a Ghost site into a static, read-only website" \
      org.opencontainers.image.source="https://github.com/synapsmedia/ghost-archiver" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}"

ENV NODE_ENV=production \
    GHOST_ARCHIVER_VERSION=${VERSION} \
    OUT_DIR=/out

RUN mkdir -p /out && chown node:node /out
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY runtime ./runtime

USER node
# One archive per run: arguments after the image name go to the archiver.
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/dist/cli.js"]
