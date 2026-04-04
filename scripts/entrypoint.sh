#!/usr/bin/env bash
set -euo pipefail

# Initialize tntc config with registry and MCP endpoint
TNTC_HOME="${HOME}/.tentacular"
mkdir -p "$TNTC_HOME"

# Only write config if env vars are set (don't blank an existing config)
if [ -n "${TENTACULAR_MCP_URL:-}" ]; then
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
elif [ ! -f "$TNTC_HOME/config.yaml" ]; then
  echo "WARNING: TENTACULAR_MCP_URL not set and no existing config found" >&2
fi

# Create workspace directory on PVC (survives restarts)
mkdir -p /app/data/workspaces

# Persist Claude session state across restarts by symlinking ~/.claude to PVC
CLAUDE_DATA="/app/data/claude"
mkdir -p "$CLAUDE_DATA"
if [ -d "${HOME}/.claude" ] && [ ! -L "${HOME}/.claude" ]; then
  # First run with existing ephemeral dir — move contents to PVC
  cp -a "${HOME}/.claude/." "$CLAUDE_DATA/" 2>/dev/null || true
  rm -rf "${HOME}/.claude"
fi
ln -sfn "$CLAUDE_DATA" "${HOME}/.claude"

# Migrate sender allowlist to PVC if needed
OLD_ALLOWLIST="${HOME}/.config/thekraken/sender-allowlist.json"
NEW_ALLOWLIST="/app/data/.config/thekraken/sender-allowlist.json"
if [ -f "$OLD_ALLOWLIST" ] && [ ! -f "$NEW_ALLOWLIST" ]; then
  mkdir -p "$(dirname "$NEW_ALLOWLIST")"
  cp "$OLD_ALLOWLIST" "$NEW_ALLOWLIST"
fi

# Git-backed state initialization
if [ "${GIT_STATE_ENABLED:-}" = "true" ]; then
  GIT_STATE_DIR="/app/data/git-state"
  git config --global user.name "The Kraken"
  git config --global user.email "kraken@tentacular.dev"
  if [ -f /app/.git-credentials/token ]; then
    # Use a helper that reads the mounted Secret directly — avoids writing PAT to PVC disk
    git config --global credential.helper '!f() { echo "username=token"; echo "password=$(cat /app/.git-credentials/token)"; }; f'
  fi
  if [ -d "$GIT_STATE_DIR/.git" ]; then
    if ! (cd "$GIT_STATE_DIR" && git pull --ff-only origin "${GIT_STATE_BRANCH:-main}"); then
      echo "WARNING: git pull failed for state repo — continuing with stale local copy" >&2
    fi
  else
    git clone --branch "${GIT_STATE_BRANCH:-main}" "${GIT_STATE_REPO_URL}" "$GIT_STATE_DIR"
  fi
fi

# Append git_state to tntc config if enabled
if [ "${GIT_STATE_ENABLED:-}" = "true" ]; then
  cat >> "$TNTC_HOME/config.yaml" <<EOF
git_state:
    repo_path: /app/data/git-state
    enabled: true
EOF
fi

exec node dist/index.js "$@"
