FROM node:24.15.0-bookworm-slim@sha256:152aceace5c03e2597988763165ee33e3fd3633636db0fc983cd2e126b02cfde
LABEL org.crawlfoundry.lab="1"
RUN apt-get update -o APT::Update::Error-Mode=any \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium chromium-sandbox fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/crawl
COPY main.mjs LICENSE ./
ENV NODE_ENV=production HOME=/tmp XDG_CACHE_HOME=/tmp/cache XDG_CONFIG_HOME=/tmp/config
USER 1000:1000
ENTRYPOINT ["node", "main.mjs"]
