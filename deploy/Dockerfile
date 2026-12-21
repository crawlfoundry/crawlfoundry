ARG BASE
FROM ${BASE}
WORKDIR /srv/crawl
COPY --chown=1000:1000 . .
# Update archives unpack as 0700/0600. The separate GitHub broker only needs
# traversal of src and read access to its entry point and shared JS chunks.
RUN if [ -f src/github.mjs ]; then \
      chgrp 10001 src src/github.mjs src/chunk-*.mjs && \
      chmod g+x src && chmod g+r src/github.mjs src/chunk-*.mjs; \
    fi
ENV NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["src/main.mjs"]
