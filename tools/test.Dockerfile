# Linux environment for tools/test-linux.mjs. Holds dependencies only, no sources.
FROM node:24.24.0-bookworm-slim@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PLAYWRIGHT_BROWSERS_PATH=/browsers CI=1
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates openssl procps \
  && corepack enable pnpm && install -d -o node -g node /repo /browsers
# The browsers take longest and rarely change, so they come before the packages.
ARG PLAYWRIGHT
RUN npx -y playwright@$PLAYWRIGHT install --with-deps chromium firefox webkit && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY --chown=node:node . .
USER node
RUN corepack pnpm install --frozen-lockfile
