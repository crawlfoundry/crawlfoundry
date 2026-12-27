ARG BASE
FROM ${BASE}
WORKDIR /srv/crawl
COPY --chown=1000:1000 . .
# Update archives unpack as 0700/0600. The separate GitHub broker only needs
# traversal of src and read access to its entry point and shared JS chunks.
RUN if [ -f src/github.mjs ]; then \
      test -s src/places.br && \
      chgrp 10001 src src/github.mjs src/chunk-*.mjs && \
      chmod g+x src && chmod g+r src/github.mjs src/chunk-*.mjs; \
    fi
# New volumes copy these owners. The broker refuses any other owner or mode.
RUN mkdir -p /run/cf-github /var/lib/cf-github && \
    chown 10001:10001 /run/cf-github /var/lib/cf-github && \
    chmod 0750 /run/cf-github && chmod 0700 /var/lib/cf-github
ENV NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["src/main.mjs"]
