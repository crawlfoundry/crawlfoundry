FROM __NODE_IMAGE__
LABEL org.crawlfoundry.renderer="1"
RUN apt-get update -o APT::Update::Error-Mode=any \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium-headless-shell chromium chromium-sandbox fonts-liberation \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /srv/crawl
RUN install -o 1000 -g 1000 -m 0700 -d /srv/crawl/render
COPY main.mjs LICENSE ./
COPY node_modules/playwright-core ./node_modules/playwright-core
ENV NODE_ENV=production HOME=/tmp XDG_CACHE_HOME=/tmp/cache XDG_CONFIG_HOME=/tmp/config
USER 1000:1000
ENTRYPOINT ["node","main.mjs"]
