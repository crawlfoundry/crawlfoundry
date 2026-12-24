# Linux environment for tools/test-linux.mjs. Holds dependencies only, no sources.
FROM node:24.15.0-bookworm-slim@sha256:152aceace5c03e2597988763165ee33e3fd3633636db0fc983cd2e126b02cfde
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
