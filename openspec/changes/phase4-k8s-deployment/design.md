## Context

After Phases 0-3, The Kraken v2 is a single Node.js process that connects to Slack via Socket Mode and runs Claude agents in-process via the Agent SDK. It needs to run in the same Kubernetes cluster as tentacular-mcp. The v1 Kraken used a two-container pod (app + DinD sidecar). v2 is a single container.

## Goals / Non-Goals

**Goals:**
- Multi-stage Dockerfile that builds a minimal production image
- Helm chart for Kubernetes deployment with all required resources
- NetworkPolicy restricting egress to Slack, Anthropic, and tentacular-mcp only
- PVC for SQLite database persistence
- GitHub Actions workflow for image builds on tag push
- Health probe endpoint for Kubernetes liveness/readiness checks

**Non-Goals:**
- Horizontal scaling (single instance due to SQLite)
- High availability or failover
- Ingress (Socket Mode is outbound-only)
- Helm repository publishing (chart lives in repo)
- Custom domain or TLS (no inbound traffic)

## Decisions

### 1. Multi-stage Dockerfile

**Choice:** Two-stage build: Node.js builder (`npm ci` + `npm run build`) -> slim runtime (`node:22-slim` with `dist/` and `node_modules/`). Includes HEALTHCHECK directive. No docker.io dependencies.

**Rationale:** node:22-slim for LTS support. Keeps image size small (~150MB vs ~800MB with full build tooling). No dev dependencies in production image. Non-root user (node).

### 2. Helm chart structure

**Choice:** Standard Helm chart at `charts/thekraken2/` with values.yaml for all configurable parameters.

**Rationale:** Consistent with tentacular-mcp's chart structure. Helm is the standard deployment tool for the Tentacular platform.

**Resources:**
- Deployment (1 replica, non-root, resource limits, **Recreate** strategy — SQLite doesn't support concurrent writers)
- Single PVC with **subPaths** for data/, groups/, store/ (simpler than multiple PVCs, one backup target)
- ConfigMap (non-secret config: MCP URL, model name)
- Secret (tokens: SLACK_BOT_TOKEN, SLACK_APP_TOKEN, ANTHROPIC_API_KEY, TENTACULAR_MCP_TOKEN)
- NetworkPolicy (egress whitelist, **explicit ingress deny**)
- ServiceAccount with configmap access (stripped pod access — no containers to watch), passes pod security **restricted** standard

### 3. NetworkPolicy egress whitelist

**Choice:** Deny-all egress by default, allow only:
- Slack WebSocket: `wss-primary.slack.com`, `wss-backup.slack.com` (port 443)
- Slack API: `slack.com` (port 443)
- Anthropic API: `api.anthropic.com` (port 443)
- tentacular-mcp: in-cluster service (port 8080)
- DNS: kube-dns (port 53, UDP+TCP)

**Rationale:** Minimal egress surface. The bot only needs three external services. All K8s access goes through tentacular-mcp (in-cluster), not directly to the K8s API.

### 4. SQLite on PVC

**Choice:** Mount PVC at `/app/data/` for SQLite database. Accept that PVC loss means data loss.

**Rationale:** SQLite is already the database. Moving to Postgres would be over-engineering for an eval-phase bot. PVC provides persistence across pod restarts. Data is recoverable from Slack's own message history if the PVC is lost.

### 5. Health probe endpoint

**Choice:** Add minimal HTTP health endpoint (e.g., `GET /healthz` on port 3000) that returns 200 when Slack is connected.

**Rationale:** Kubernetes needs liveness/readiness probes. Slack connection status is the meaningful health signal.

## Risks / Trade-offs

**[Risk] PVC loss causes data loss** -> Mitigation: Acceptable for eval phase. Conversation data exists in Slack. Group registrations can be recreated.

**[Risk] NetworkPolicy with domain names is fragile (IPs change)** -> Mitigation: Use CIDR ranges for well-known services or accept DNS-based policies if the CNI supports them (Cilium does).

**[Risk] Single replica means downtime during updates** -> Mitigation: Acceptable for eval. Recreate strategy ensures clean SQLite handoff (no concurrent writers).
