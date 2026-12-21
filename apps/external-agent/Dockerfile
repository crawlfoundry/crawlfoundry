FROM __NODE_IMAGE__
WORKDIR /srv/agent
COPY --chown=1000:1000 main.mjs LICENSE ./
USER 1000:1000
ENTRYPOINT ["node", "--permission", "main.mjs"]
CMD ["--watch"]
