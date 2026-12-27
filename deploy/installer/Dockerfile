ARG BASE
ARG CLI
FROM ${CLI} AS cli
FROM ${BASE}
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /srv/crawl
ARG TARGETARCH
COPY cf.mjs main.mjs LICENSE ./
COPY templates ./templates
COPY images ./images
COPY published-${TARGETARCH}.json ./images/published.json
ENTRYPOINT ["node", "/srv/crawl/main.mjs"]
