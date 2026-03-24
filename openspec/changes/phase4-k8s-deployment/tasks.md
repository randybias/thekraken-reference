## 1. Health endpoint

- [ ] 1.1 Add minimal HTTP server in `src/health.ts`: listen on port 3000, serve `GET /healthz`
- [ ] 1.2 Return 200 `{"status":"ok"}` when Slack channel is connected, 503 `{"status":"disconnected"}` otherwise
- [ ] 1.3 Start health server from `src/index.ts` at startup

## 2. Dockerfile

- [ ] 2.1 Create `Dockerfile` at project root with two-stage build (node:22 builder, node:22-slim runtime)
- [ ] 2.2 Builder stage: `COPY package*.json`, `npm ci`, `COPY src/ tsconfig.json`, `npm run build`
- [ ] 2.3 Runtime stage: copy `dist/`, `node_modules/` (production), run as `node` user
- [ ] 2.4 Set entrypoint to `node dist/index.js`, expose port 3000, add HEALTHCHECK
- [ ] 2.5 Verify `docker build .` succeeds and image is under 200MB

## 3. Helm chart

- [ ] 3.1 Create `charts/thekraken2/Chart.yaml` with metadata
- [ ] 3.2 Create `charts/thekraken2/values.yaml` with configurable image, resources, PVC size, MCP URL
- [ ] 3.3 Create Deployment template: single container, Recreate strategy, env from Secret+ConfigMap, single PVC with subPath mounts (data/, groups/, store/), liveness/readiness probes on `/healthz`, passes restricted pod security standard
- [ ] 3.4 Create PVC template: single 1Gi ReadWriteOnce PVC
- [ ] 3.5 Create Secret template: SLACK_BOT_TOKEN, SLACK_APP_TOKEN, ANTHROPIC_API_KEY, TENTACULAR_MCP_TOKEN
- [ ] 3.6 Create ConfigMap template: TENTACULAR_MCP_URL, ANTHROPIC_MODEL, non-secret config
- [ ] 3.7 Create NetworkPolicy template: deny-all egress + explicit ingress deny, allow Slack/Anthropic/tentacular-mcp/kube-dns
- [ ] 3.8 Create ServiceAccount template with configmap access (no pod access — stripped vs v1)
- [ ] 3.9 Run `helm lint charts/thekraken2/` — zero errors

## 4. CI/CD

- [ ] 4.1 Create `.github/workflows/docker-build.yml`: trigger on `v*` tags, build and push to `ghcr.io/randybias/thekraken2`
- [ ] 4.2 Tag image with both git tag and `latest`

## 5. Cleanup

- [ ] 5.1 Delete `container/` directory (if not already deleted in Phase 2)
- [ ] 5.2 Update `.env.example` with complete variable documentation for both local dev and K8s
- [ ] 5.3 Update README.md with K8s deployment instructions
