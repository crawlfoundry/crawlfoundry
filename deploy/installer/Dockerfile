ARG BASE
ARG CLI
FROM ${CLI} AS cli
FROM ${BASE}
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /srv/crawl
COPY . .
ENTRYPOINT ["node", "/srv/crawl/main.mjs"]
