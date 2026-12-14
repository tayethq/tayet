# Thin image of the agent sidecar (PLANO-AGENTES S7.1, §0.3.8): the same tarball as the npm package,
# installed globally. Build context = this directory with `tayet-agent.tgz` from `npm pack` (the
# release workflow and the local probe both make it). The credential comes only from the environment
# (TAYET_AGENT_TOKEN); no port is published by default.
# Base: node:24-trixie-slim, pinned to the digest of infra/deploy/compose.yaml.
FROM node@sha256:dba4ec110a0d6a2f5c030319586a231e634325e344b80577e25f9cbf303aa6f7

ENV NODE_ENV=production
COPY tayet-agent.tgz /tmp/tayet-agent.tgz
# The agent never calls npm, npx or corepack at runtime: once the tarball is installed, the package
# managers leave the image, so the npm bundled in the base is not shipped (nor scanned) with the agent.
# The Debian -slim base lags behind Debian's -security channel, so the build applies the fixes already
# published there (the base's own apt sources include it). The release SBOM records the exact version of
# every package in the image.
RUN apt-get update \
  && apt-get -y --no-install-recommends upgrade \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g /tmp/tayet-agent.tgz \
  && rm /tmp/tayet-agent.tgz \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /root/.npm \
  && mkdir /data \
  && chown node:node /data

USER node
VOLUME /data
ENTRYPOINT ["tayet-agent","--store","/data","--listen","0.0.0.0:7878"]
