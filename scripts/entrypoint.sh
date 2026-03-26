#!/usr/bin/env bash
set -euo pipefail

# Initialize tntc config with registry and MCP endpoint
TNTC_HOME="${HOME}/.tentacular"
mkdir -p "$TNTC_HOME"

cat > "$TNTC_HOME/config.yaml" <<EOF
environments:
    default:
        mcp_endpoint: ${TENTACULAR_MCP_URL:-}
        oidc_issuer: ${OIDC_ISSUER:-}
        oidc_client_id: ${OIDC_CLIENT_ID:-}
default_env: default
registry: ${TNTC_REGISTRY:-ghcr.io/randybias}
workspace: /app/data/workspaces
EOF

# Create workspace directory on PVC (survives restarts)
mkdir -p /app/data/workspaces

exec node dist/index.js "$@"
