## 1. Cursor Safety (Phase 1)

- [x] 1.1 Remove eager cursor advancement at lines 244-246 in src/index.ts
- [x] 1.2 Remove OIDC cursor rollback no-ops at lines 344-346 and 350-351
- [x] 1.3 Add newestTs and rewrite error handling at lines 473-512 with deferred cursor logic

## 2. Resource Scaling (Phase 2)

- [x] 2.1 Bump resource limits to 4CPU/8Gi in charts/thekraken2/values.yaml

## 3. Redeploy Resilience (Phase 2b)

- [x] 3.1 Move SENDER_ALLOWLIST_PATH to DATA_DIR in src/config.ts
- [x] 3.2 Add allowlist migration to scripts/entrypoint.sh
- [x] 3.3 Add IPC error file cleanup (7-day TTL) in src/ipc.ts
- [x] 3.4 Add conversation archive retention (max 100) in src/agent-manager.ts

## 4. Git-State Integration (Phase 3)

- [x] 4.1 Add git package to Dockerfile
- [x] 4.2 Add gitState section to charts/thekraken2/values.yaml
- [x] 4.3 Add git-credentials volume/mount to charts/thekraken2/templates/deployment.yaml
- [x] 4.4 Add GIT_STATE_* env vars to charts/thekraken2/templates/configmap.yaml
- [x] 4.5 Add SSH egress rule to charts/thekraken2/templates/networkpolicy.yaml
- [x] 4.6 Add git clone/pull and tntc git_state config to scripts/entrypoint.sh

## 5. Verification

- [x] 5.1 Type-check with npx tsc --noEmit
- [x] 5.2 Run npm test (319/319 passed)
- [x] 5.3 Render Helm templates with helm template
- [x] 5.4 Code review for correctness, security, edge cases
- [x] 5.5 Security review of git credential handling
