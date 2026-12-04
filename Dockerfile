# Lens Flare: backend + built frontend in one container, served on port 3000.

# Debian (glibc) so sharp and sqlite3 can use their prebuilt binaries.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# "/" makes the frontend call the API on its own origin.
ENV VITE_API_BASE_URL=/
RUN npm run build

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    SQLITE_PATH=/app/data/lens-flare.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/src/frontend/dist ./src/frontend/dist
# Used by the PDF export
COPY src/frontend/public/images/lens-flare-logo.png ./src/frontend/public/images/
RUN mkdir -p uploads data && chown node:node uploads data
USER node
VOLUME ["/app/uploads", "/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/backend/server.js"]
