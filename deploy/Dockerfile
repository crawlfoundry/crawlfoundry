ARG BASE
ARG PG
FROM ${PG} AS pgtools
FROM ${BASE}
# Keep musl dependencies separate from Node's glibc runtime.
COPY --from=pgtools /usr/local/ /opt/pg/
COPY --from=pgtools /lib/ /opt/pg-system/lib/
COPY --from=pgtools /usr/lib/ /opt/pg-system/usr/lib/
COPY --from=pgtools /usr/share/icu/ /usr/share/icu/
RUN for loader in /opt/pg-system/lib/ld-musl-*.so.1; do \
      ln -s "$loader" "/lib/$(basename "$loader")" && \
      echo '/opt/pg/lib:/opt/pg-system/lib:/opt/pg-system/usr/lib' > "/etc/$(basename "$loader" .so.1).path"; \
    done && /opt/pg/bin/pg_dump --version && /opt/pg/bin/postgres --version && \
    mkdir /var/lib/cf-backups /var/lib/cf-check && chown 1000:1000 /var/lib/cf-backups /var/lib/cf-check && \
    chmod 0700 /var/lib/cf-backups /var/lib/cf-check
USER 1000:1000
RUN --mount=type=tmpfs,target=/tmp /opt/pg/bin/initdb -D /tmp/data -U postgres --auth-local=trust --auth-host=scram-sha-256 --locale=C -E UTF8
USER root
# End backup tools
WORKDIR /srv/crawl
COPY --chown=1000:1000 . .
# Update archives unpack as 0700/0600. The separate GitHub broker only needs
# traversal of src and read access to its entry point and shared JS chunks.
RUN if [ -f src/github.mjs ]; then \
      test -s src/places.br && test -s web/starter-*.tgz && \
      chgrp 10001 src src/github.mjs src/chunk-*.mjs && \
      chmod g+x src && chmod g+r src/github.mjs src/chunk-*.mjs; \
    fi
# New volumes copy these owners. The broker refuses any other owner or mode.
RUN mkdir -p /run/cf-github /var/lib/cf-github && \
    chown 10001:10001 /run/cf-github /var/lib/cf-github && \
    chmod 0750 /run/cf-github && chmod 0700 /var/lib/cf-github
RUN mkdir /run/cf-catalog && chown 1000:1000 /run/cf-catalog && chmod 0700 /run/cf-catalog
ENV NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["src/main.mjs"]
