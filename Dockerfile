# Stage 1: Build
FROM node:22 AS builder

WORKDIR /build

COPY package*.json ./
RUN npm ci

COPY src/ ./src/
COPY tsconfig.json ./
RUN npm run build

# Download tntc CLI binary (linux/amd64)
ARG TNTC_VERSION=latest
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && if [ "$TNTC_VERSION" = "latest" ]; then \
       TNTC_VERSION=$(curl -fsSL https://api.github.com/repos/randybias/tentacular/releases/latest | grep '"tag_name"' | sed 's/.*"tag_name": *"\(.*\)".*/\1/'); \
     fi \
  && curl -fsSL "https://github.com/randybias/tentacular/releases/download/${TNTC_VERSION}/tntc_linux_amd64" -o /usr/local/bin/tntc \
  && chmod +x /usr/local/bin/tntc

# Stage 2: Runtime
FROM node:22-slim AS runtime

WORKDIR /app

# Copy production dependencies and compiled output
COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /build/dist/ ./dist/

# Copy tntc CLI
COPY --from=builder /usr/local/bin/tntc /usr/local/bin/tntc

# Bundle Tentacular SKILL.md so the agent can reference it for platform knowledge
COPY skills/tentacular/SKILL.md /app/SKILL.md

# Data, groups, store directories (mounted as PVC subPaths in K8s)
RUN mkdir -p /app/data/audit /app/groups /app/store

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/healthz', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

# Run as non-root node user (UID 1000)
USER node

ENTRYPOINT ["node", "dist/index.js"]
