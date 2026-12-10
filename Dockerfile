# Three stages keep the final image small: dev dependencies and TypeScript never reach it.

# 1. Production dependencies only (better-sqlite3 ships a prebuilt binary for this base image).
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 2. Compile TypeScript with the full dependency set.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
RUN npm run build

# 3. Runtime image: production node_modules, compiled JavaScript and the documents.
FROM node:22-slim
ENV NODE_ENV=production \
    GKA_HOST=0.0.0.0 \
    GKA_DB_PATH=/app/data/db/gka.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY data/documents ./data/documents
# Keys and the audit log are stored here; compose mounts a named volume on this directory.
RUN mkdir -p /app/data/db && chown node:node /app/data/db
USER node
EXPOSE 8000 8001
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.GKA_PORT || 8000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/src/api/main.js"]
