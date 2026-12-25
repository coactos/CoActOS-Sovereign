# The agent service. Build it from the repository's folder; see docker-compose.yml here.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY vta-core/package.json vta-core/
COPY client-core/package.json client-core/
COPY agent-service/package.json agent-service/
RUN npm ci --omit=dev --workspace=@coactos/agent-service --include-workspace-root && npm cache clean --force

FROM node:24-slim
ARG VERSION
ARG GIT_SHA
LABEL org.opencontainers.image.title="coactos-agents" \
      org.opencontainers.image.version="${VERSION:-dev}" \
      org.opencontainers.image.revision="${GIT_SHA:-}" \
      org.opencontainers.image.source="https://github.com/coactos/CoActOS-Sovereign" \
      org.opencontainers.image.licenses="(AGPL-3.0-only OR LicenseRef-CoActOS-Commercial)"
# AGENTS_NEED_KMS: never fall back to a master key in a file beside the data.
ENV NODE_ENV=production \
    AGENTS_DIR=/data \
    AGENTS_NEED_KMS=1
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json test-loader.mjs ./
COPY vta-core/package.json ./vta-core/package.json
COPY vta-core/src ./vta-core/src
COPY client-core/package.json ./client-core/package.json
COPY client-core/src ./client-core/src
COPY agent-service/package.json ./agent-service/package.json
COPY agent-service/bin ./agent-service/bin
COPY agent-service/src ./agent-service/src
RUN printf '#!/bin/sh\nexec node --no-warnings /app/agent-service/bin/agents.mjs "$@"\n' > /usr/local/bin/agents \
 && chmod 755 /usr/local/bin/agents \
 && mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s --retries=3 CMD agents health
ENTRYPOINT ["agents"]
CMD ["run"]
