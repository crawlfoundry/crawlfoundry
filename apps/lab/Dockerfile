FROM node:24.24.0-bookworm-slim@sha256:1e2a191da7ef812346099744c3eabe9206ad21fdde53e9c2f5d2eaa76aeb60e0
LABEL org.crawlfoundry.lab="1"
RUN apt-get update -o APT::Update::Error-Mode=any \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium chromium-sandbox fonts-liberation nftables dnsmasq-base \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/crawl
COPY main.mjs LICENSE ./
ENV NODE_ENV=production HOME=/tmp XDG_CACHE_HOME=/tmp/cache XDG_CONFIG_HOME=/tmp/config
USER 1000:1000
ENTRYPOINT ["node", "main.mjs"]
