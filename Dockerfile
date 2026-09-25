# CoActOS-Sovereign instance image.
# Runs the TypeScript server directly on Node's built-in type stripping.

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY vta-core/package.json vta-core/
COPY client-core/package.json client-core/
COPY server/package.json server/
COPY mobile/package.json mobile/
# Production deps for the server (plus the trust stack's root deps) only; not the mobile app.
RUN npm ci --omit=dev --workspace=@coactos/server --include-workspace-root \
 && npm cache clean --force

FROM node:24-slim
ENV NODE_ENV=production \
    COACTOS_DATA_DIR=/data \
    COACTOS_SECRETS_DIR=/secrets \
    PORT=3000
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json test-loader.mjs ./
COPY src ./src
COPY agent-app ./agent-app
COPY vta-core/package.json ./vta-core/package.json
COPY vta-core/src ./vta-core/src
COPY client-core/package.json ./client-core/package.json
COPY client-core/src ./client-core/src
COPY server/package.json ./server/package.json
COPY server/bin ./server/bin
COPY server/src ./server/src
COPY server/migrations ./server/migrations

# Volume mount points owned by the unprivileged runtime user (named volumes
# inherit this ownership on first mount).
RUN mkdir -p /data /secrets && chown node:node /data /secrets
USER node

EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/bin/start.mjs"]
