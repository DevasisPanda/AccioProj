# Stage 1: Install workspace dependencies and build the web frontend bundle.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
COPY infra/config.ts ./infra/config.ts
COPY tsconfig*.json ./
RUN npm ci --include=dev --no-audit --no-fund && npm run build

# Stage 2: Least-privileged non-root runtime image.
# tsx stays in node_modules until workspace packages (@krikbuzz/*) publish compiled JS outputs.
# Migrations remain at packages/db/migrations relative to packages/db/src/migrate.ts.
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/tsconfig*.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/server ./apps/server
COPY --from=build --chown=node:node /app/apps/worker ./apps/worker
COPY --from=build --chown=node:node /app/apps/web/package.json ./apps/web/package.json
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/infra/config.ts ./infra/config.ts
USER node
EXPOSE 3000
CMD ["node", "--import", "tsx", "apps/server/src/main.ts"]
