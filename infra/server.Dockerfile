FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps ./apps
COPY infra ./infra
COPY tsconfig*.json ./
RUN npm ci --no-audit --no-fund
RUN npm run build
EXPOSE 3000
CMD ["node","--import","tsx","apps/server/src/main.ts"]
