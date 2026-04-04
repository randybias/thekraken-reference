# Single-stage build: node:22 has build tools needed for better-sqlite3 native module
FROM node:22

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Disable husky in CI/Docker
ENV HUSKY=0

COPY package*.json ./
RUN npm ci

COPY src/ ./src/
COPY tsconfig.json ./
RUN npm run build

# Prune to production deps only (keeps compiled .node files)
RUN npm prune --omit=dev

# Remove source and dev artifacts
RUN rm -rf src/ tsconfig.json .husky/

# Download tntc CLI binary (auto-detect arch from TARGETARCH)
ARG TNTC_VERSION=latest
ARG TARGETARCH
RUN if [ "$TNTC_VERSION" = "latest" ]; then \
      TNTC_VERSION=$(curl -fsSL https://api.github.com/repos/randybias/tentacular/releases/latest | grep '"tag_name"' | sed 's/.*"tag_name": *"\(.*\)".*/\1/'); \
    fi \
  && TNTC_ARCH="${TARGETARCH}" \
  && if [ "$TNTC_ARCH" = "amd64" ]; then TNTC_ARCH="amd64"; elif [ "$TNTC_ARCH" = "arm64" ]; then TNTC_ARCH="arm64"; fi \
  && curl -fsSL "https://github.com/randybias/tentacular/releases/download/${TNTC_VERSION}/tntc_linux_${TNTC_ARCH}" -o /usr/local/bin/tntc \
  && chmod +x /usr/local/bin/tntc

# Bundle Tentacular skill (SKILL.md + references/)
COPY skills/tentacular/SKILL.md /app/SKILL.md
COPY skills/tentacular/references/ /app/references/

# Bundle default group configs (persona, global memory)
COPY groups/ /app/groups/

# Entrypoint script (initializes tntc config, creates workspace dir)
COPY scripts/entrypoint.sh /app/scripts/entrypoint.sh
RUN chmod +x /app/scripts/entrypoint.sh

# Data, groups, store, workspaces directories — owned by node user
RUN mkdir -p /app/data/audit /app/data/workspaces /app/store && chown -R node:node /app/data /app/groups /app/store

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:3000/healthz', r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

# Run as non-root node user (UID 1000)
USER node

ENTRYPOINT ["/app/scripts/entrypoint.sh"]
