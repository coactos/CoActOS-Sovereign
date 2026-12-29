# CoActOS-Sovereign instance image.
# Runs the TypeScript server directly on Node's built-in type stripping.

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY app-core/package.json app-core/
COPY vta-core/package.json vta-core/
COPY client-core/package.json client-core/
COPY server/package.json server/
COPY mobile/package.json mobile/
# Production deps for the server (plus the trust stack's root deps) only; not the mobile app.
RUN npm ci --omit=dev --workspace=@coactos/server --include-workspace-root \
 && npm cache clean --force

# The web app: the same Expo code as the phone app, exported for browsers.
FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY app-core/package.json app-core/
COPY vta-core/package.json vta-core/
COPY client-core/package.json client-core/
COPY server/package.json server/
COPY mobile/package.json mobile/
RUN npm ci --workspace=@coactos/mobile --include-workspace-root && npm cache clean --force
COPY tsconfig.json test-loader.mjs ./
COPY vta-core ./vta-core
COPY client-core ./client-core
COPY mobile ./mobile
RUN cd mobile && CI=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 npx expo export --platform web --output-dir dist

FROM node:24-slim
ARG VERSION
ARG GIT_SHA
LABEL org.opencontainers.image.title="coactos-instance" \
      org.opencontainers.image.description="CoActOS-Sovereign hosted instance server" \
      org.opencontainers.image.version="${VERSION:-dev}" \
      org.opencontainers.image.revision="${GIT_SHA:-}" \
      org.opencontainers.image.source="https://github.com/coactos/CoActOS-Sovereign" \
      org.opencontainers.image.licenses="(AGPL-3.0-only OR LicenseRef-CoActOS-Commercial)"
ENV NODE_ENV=production \
    COACTOS_DATA_DIR=/data \
    COACTOS_SECRETS_DIR=/secrets \
    PORT=3000 \
    COACTOS_GIT_SHA=${GIT_SHA:-}
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json test-loader.mjs ./
COPY vta-core/package.json ./vta-core/package.json
COPY vta-core/src ./vta-core/src
COPY client-core/package.json ./client-core/package.json
COPY client-core/src ./client-core/src
COPY server/package.json ./server/package.json
COPY server/bin ./server/bin
COPY server/src ./server/src
COPY server/migrations ./server/migrations
# The made-up members of a demo organization (see the top of the file).
COPY server/scripts/demo.ts ./server/scripts/demo.ts
COPY --from=web /app/mobile/dist ./web

# Volume mount points owned by the unprivileged runtime user (named volumes
# inherit this ownership on first mount).
RUN mkdir -p /data /secrets && chown node:node /data /secrets
USER node

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/bin/start.mjs"]
