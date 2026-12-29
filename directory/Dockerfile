# The public CoActOS instance directory — a standalone service.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY vta-core/package.json vta-core/
COPY client-core/package.json client-core/
COPY directory/package.json directory/
RUN npm ci --omit=dev --workspace=@coactos/directory --include-workspace-root && npm cache clean --force

FROM node:24-slim
ARG VERSION
ARG GIT_SHA
LABEL org.opencontainers.image.title="coactos-directory" \
      org.opencontainers.image.version="${VERSION:-dev}" \
      org.opencontainers.image.revision="${GIT_SHA:-}" \
      org.opencontainers.image.source="https://github.com/coactos/CoActOS-Sovereign" \
      org.opencontainers.image.licenses="(AGPL-3.0-only OR LicenseRef-CoActOS-Commercial)"
ENV NODE_ENV=production \
    COACTOS_GIT_SHA=${GIT_SHA:-}
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json test-loader.mjs ./
COPY vta-core/package.json ./vta-core/package.json
COPY vta-core/src ./vta-core/src
COPY client-core/package.json ./client-core/package.json
COPY client-core/src ./client-core/src
COPY directory/package.json ./directory/package.json
COPY directory/bin ./directory/bin
COPY directory/src ./directory/src
COPY server/src/directory/landscape.ts ./server/src/directory/landscape.ts
COPY landing/logo.png landing/favicon.png landing/icon.png ./landing/
RUN mkdir -p /data
EXPOSE 8788
CMD ["node", "directory/bin/start.mjs"]