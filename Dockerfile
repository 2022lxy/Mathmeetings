# syntax=docker/dockerfile:1
FROM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY tsconfig.json ./
COPY apps ./apps
COPY packages ./packages
COPY deploy/database.mjs ./deploy/database.mjs
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit --no-fund \
    && npm run build \
    && npm prune --omit=dev --no-audit --no-fund \
    && mkdir -p /runtime/apps/web \
    && mv package.json node_modules packages deploy /runtime/ \
    && mv apps/server /runtime/apps/server \
    && mv apps/web/dist /runtime/apps/web/dist

FROM node:22.23.5-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/app/data/mathmeeting.sqlite \
    WEB_DIST=/app/apps/web/dist
WORKDIR /app
RUN install -d -o node -g node -m 0700 /app/data
COPY --from=build --chown=node:node /runtime/ ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=4 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
