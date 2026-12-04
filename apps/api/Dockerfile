# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM base AS manifests
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

FROM manifests AS build-dependencies
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --workspace=cure-api --no-audit --no-fund

FROM build-dependencies AS migration
COPY apps/api/prisma.config.ts ./apps/api/
COPY apps/api/prisma/schema.prisma ./apps/api/prisma/
COPY apps/api/prisma/migrations ./apps/api/prisma/migrations
USER node
CMD ["npm", "run", "db:migrate", "--workspace=cure-api"]

FROM migration AS build
USER root
COPY apps/api/ ./apps/api/
RUN DATABASE_URL=mysql://build:build@localhost:3306/build npm run prisma:generate \
    && npm run build

FROM manifests AS production-dependencies
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --workspace=cure-api --omit=dev --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production PORT=3000
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/apps/api/dist ./apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/v1/ready', { signal: AbortSignal.timeout(4000) }).then(r => { if (!r.ok) process.exitCode = 1 }).catch(() => { process.exitCode = 1 })"]
CMD ["node", "dist/main.js"]
