ARG BASE
FROM ${BASE}
WORKDIR /srv/crawl
COPY --chown=1000:1000 . .
ENV NODE_ENV=production
USER 1000:1000
ENTRYPOINT ["node"]
CMD ["src/main.mjs"]
