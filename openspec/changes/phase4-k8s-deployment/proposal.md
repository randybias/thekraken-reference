## Why

The Kraken v2 needs to run in the same Kubernetes cluster as tentacular-mcp. Without a Helm chart and deployment manifests, there is no repeatable way to deploy, configure, or upgrade it. The single-container architecture (no DinD sidecar) simplifies deployment significantly compared to v1.

## What Changes

- **New `Dockerfile`** (project root): Multi-stage build — `npm ci` + `npm run build` in builder stage, copy `dist/` and `node_modules/` to slim runtime image. No DinD, no agent-runner, no container skills.
- **New `charts/thekraken2/`**: Helm chart with Deployment, Service, ConfigMap, Secret, PVC, NetworkPolicy, ServiceAccount.
  - Single-container pod (no sidecar)
  - PVC for SQLite database persistence (`data/` directory)
  - ConfigMap for non-secret config (TENTACULAR_MCP_URL, ANTHROPIC_MODEL)
  - Secret for tokens (SLACK_BOT_TOKEN, SLACK_APP_TOKEN, ANTHROPIC_API_KEY, TENTACULAR_MCP_TOKEN)
  - NetworkPolicy: egress to Slack API (wss://wss-primary.slack.com), tentacular-mcp service, Anthropic API; deny all other egress. Ingress denied (Socket Mode is outbound-only).
  - ServiceAccount with no RBAC (all K8s access goes through tentacular-mcp)
- **Delete `container/` directory**: Replaced by root Dockerfile. Container agent-runner, skills, and build.sh are all obsolete after Phase 2.
- **New `.github/workflows/docker-build.yml`**: Build and push image to GHCR on tag push.
- **Update `.env.example`**: Document all required env vars for both local dev and K8s deployment.

## Capabilities

### New Capabilities
- `docker-image`: Multi-stage Dockerfile for single-container deployment — Node.js runtime with compiled TypeScript, no DinD dependencies
- `helm-chart`: Kubernetes deployment via Helm — Deployment, PVC, NetworkPolicy, Secret/ConfigMap management, health probes
- `ci-docker`: GitHub Actions workflow for building and pushing container images to GHCR on tag

### Modified Capabilities
<!-- No spec-level requirement changes — this is purely deployment/packaging -->

## Impact

- **Deployment**: Moves from DinD two-container pod to single-container pod. Helm chart is the canonical deployment method.
- **Storage**: SQLite database persisted on PVC. Loss of PVC means loss of conversation history and group registrations (acceptable for eval phase).
- **Networking**: NetworkPolicy restricts egress to three endpoints (Slack, Anthropic, tentacular-mcp). This is significantly tighter than v1 which needed Docker Hub access for image pulls.
- **CI/CD**: New GitHub Actions workflow. Image tagged with git tag (lockstep with tentacular releases is NOT required — thekraken2 has independent versioning).
- **Security**: No privileged containers, no DinD, no host Docker socket. Runs as non-root (node user). ANTHROPIC_API_KEY stored in K8s Secret, not baked into image.
