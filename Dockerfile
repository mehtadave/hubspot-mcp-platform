# === Build Stage ===
FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY mcp-server/ ./mcp-server/
COPY skills/ ./skills/
COPY security/ ./security/
COPY integrations/ ./integrations/
COPY human-in-loop/ ./human-in-loop/
COPY audit/ ./audit/
COPY configs/ ./configs/
RUN npx tsc

# === Runtime Stage ===
FROM node:20-alpine AS runtime
WORKDIR /app
RUN addgroup -S mcp && adduser -S mcp -G mcp
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=builder /app/dist ./dist
RUN mkdir -p logs && chown -R mcp:mcp /app
USER mcp
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "process.exit(0)"
CMD ["node", "dist/mcp-server/index.js"]
