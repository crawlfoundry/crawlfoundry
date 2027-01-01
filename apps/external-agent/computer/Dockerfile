# Contains only our own code. The program of the provider is loaded at setup,
# unchanged, from its official source.
ARG BASE=__NODE_IMAGE__
FROM ${BASE}
RUN mkdir -p /srv /link /programs /login /work /etc/claude-code /etc/codex /etc/gemini-cli \
  && chown 1000:1000 /link /programs /login /work && chmod 700 /link /login
COPY claude-managed-settings.json /etc/claude-code/managed-settings.json
COPY codex-requirements.toml /etc/codex/requirements.toml
COPY gemini-settings.json /etc/gemini-cli/settings.json
COPY catalog.json computer.mjs LICENSE /srv/
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["node", "/srv/computer.mjs"]
