## Context

The Kraken is a Slack bot (Node.js + Claude Agent SDK) deployed to Kubernetes in namespace `tentacular-kraken`. It processes Slack messages, dispatches to Claude agents, and posts replies. A PVC (1Gi, local-path) mounts three subPaths: `/app/data`, `/app/groups`, `/app/store`. SQLite DB at `/app/store/messages.db` holds all state.

Three issues found during Apr 3-4 E2E testing:

1. **P0 cursor bug:** `lastAgentTimestamp` cursor advances before agent processing completes (`src/index.ts` line 244). If the pod is killed mid-processing, the cursor has already moved past the message but no reply was sent. Messages are permanently lost. Confirmed on thread `C0AMY8XNBV2:1775252276.027799` -- cursor was at `09:36:29` on a stuck attempt, permanently skipping the user's `08:34:49` message.
2. **Resource limits too low:** Current 500m CPU / 512Mi memory is tight for `MAX_CONCURRENT_AGENTS=30`. Agents accumulate prompt context buffers in memory. Cluster has 94% CPU and 49% memory headroom at idle.
3. **Sender allowlist not on PVC:** `~/.config/thekraken/sender-allowlist.json` lives on the container filesystem and is lost on every redeployment.

Additionally, the broader git-backed state initiative requires container-side support: git in the image, credential handling, clone/pull on boot, and tntc CLI config for the deploy gate.

## Goals / Non-Goals

**Goals:**

- Fix message loss on pod kill (deferred cursor advancement)
- All mutable state survives redeployment (sender allowlist to PVC)
- Resource limits adequate for 30 concurrent agents (4 CPU / 8Gi)
- IPC error files and conversation archives bounded (TTL and retention)
- Container ready for git-backed state repo (git, credentials, entrypoint init)

**Non-Goals:**

- CLI-side deploy gate implementation (owned by the other Claude Code instance)
- SOPS/age encryption setup
- State repo provisioning or bootstrap
- Backwards compatibility (explicitly not required per user)

## Decisions

### 1. Deferred cursor advancement

**Choice:** Advance `lastAgentTimestamp` cursor only after successful output or error-with-output-sent. Remove the eager advancement at line 244 entirely. Cursor rollback blocks become no-ops (nothing to roll back) and are removed.

**Rationale:** The current pattern is advance-then-rollback-on-failure. This inverts it to never-advance-until-confirmed. Simpler, safer, and eliminates the entire class of "cursor moved but no reply sent" bugs. On success or error-with-output-sent, the cursor advances to prevent duplicates. On error-with-no-output, the cursor stays put and the message retries naturally on the next poll cycle.

**Cursor advancement rules after this change:**

| Outcome | Cursor advances? | Reason |
|---------|:-:|--------|
| Success (reply posted) | Yes | Normal completion, prevent re-processing |
| Error but output was sent to user | Yes | User already saw a reply, retry would duplicate |
| Error with no output sent | No | Safe to retry, user saw nothing |
| OIDC re-auth needed | No | Queue until auth completes |
| Pod kill mid-processing | No | Cursor never moved, message reprocessed on restart |

### 2. Resource limits: 4 CPU / 8Gi memory

**Choice:** Bump limits to `cpu: 4000m` / `memory: 8Gi` with requests at `cpu: 500m` / `memory: 1Gi`.

**Rationale:** 30 concurrent agents each accumulate prompt context buffers. 8Gi provides ~270MB per agent. CPU is I/O-bound (API calls) but bursts for JSON serialization of large prompts. Requests are kept low so the scheduler can place the pod without over-reserving. The eastus1 cluster has 94% CPU and 49% memory free at idle.

### 3. Sender allowlist to PVC (DATA_DIR)

**Choice:** Move `SENDER_ALLOWLIST_PATH` from `~/.config/thekraken/` (container filesystem) to `/app/data/.config/thekraken/` (PVC-backed). Add a one-time copy in the entrypoint for transition (old path to new path, if old exists and new does not).

**Rationale:** No backwards compatibility migration needed (user confirmed), but the one-time copy handles the case where a running deployment has the file at the old path. After the transition copy, all new writes go to the PVC path.

### 4. IPC error file cleanup: 7-day TTL

**Choice:** Every 60 poll cycles (~60 seconds at `IPC_POLL_INTERVAL=1000ms`), scan `/app/data/ipc/errors/` and delete files older than 7 days by mtime.

**Rationale:** Error files have diagnostic value for debugging agent failures. 7 days provides enough window for investigation. Checking every 60 cycles avoids unnecessary filesystem operations on every poll. The cleanup runs in the existing IPC watcher loop -- no new timers or cron needed.

### 5. Conversation archive retention: max 100 per group

**Choice:** After archiving a new transcript in `createPreCompactHook`, check the `conversations/` directory. If it has more than 100 files, delete the oldest by mtime until 100 remain.

**Rationale:** 100 archives at ~5KB each = ~500KB per group. Negligible storage impact. Applied after each new archive so retention is enforced continuously rather than via a separate cleanup job. Oldest-by-mtime deletion preserves the most recent conversation context.

### 6. Git in Dockerfile

**Choice:** `apt-get install -y --no-install-recommends git` in the Dockerfile. The `node:22` base image is Debian-based.

**Rationale:** Required for the agent to run git commands via the Bash tool against the state repo. Adds ~50MB to the image layer. `--no-install-recommends` minimizes additional packages.

### 7. Git credentials via Kubernetes Secret

**Choice:** Mount a K8s Secret at `/app/.git-credentials/token` (read-only). Entrypoint configures `git credential.helper store` and writes an HTTPS credential entry using the token.

**Rationale:** HTTPS PAT approach (not SSH) -- simpler, works with GitHub fine-grained tokens, no SSH key management. K8s Secrets can be updated without pod restart (mounted as volume). Entrypoint re-reads the token on each boot, so credential rotation takes effect on next restart.

### 8. Entrypoint clone/pull

**Choice:** If `GIT_STATE_ENABLED=true`: clone the state repo to `/app/data/git-state` on first boot (no existing `.git` directory). On subsequent boots, `git pull --ff-only || true` to update.

**Rationale:** Clone failure is fatal (intentional) -- if git-state is explicitly enabled but the repo is unreachable, failing silently would hide configuration errors. Pull failure is non-fatal (`|| true`) so the pod starts even if the repo is temporarily unreachable; the local checkout is still usable.

### 9. tntc config: git_state section

**Choice:** When `GIT_STATE_ENABLED=true`, append `git_state.repo_path` and `git_state.enabled` to `~/.tentacular/config.yaml` in the entrypoint.

**Rationale:** The tntc CLI reads `git_state.repo_path` from config to locate the state repo for deploy gate enforcement. Interface confirmed with the other Claude Code instance (e2e_tester_manager) via agent-relay. The entrypoint already writes this config file from env vars on each boot.

## Interface Changes

### Modified: `src/config.ts`

```typescript
// Before
export const SENDER_ALLOWLIST_PATH = path.join(
  os.homedir(), '.config', 'thekraken', 'sender-allowlist.json',
);

// After
export const SENDER_ALLOWLIST_PATH = path.join(
  DATA_DIR, '.config', 'thekraken', 'sender-allowlist.json',
);
```

### Modified: `src/index.ts` cursor logic

The `processMessages()` function changes from:

```
advance cursor -> run agent -> rollback on failure
```

To:

```
run agent -> advance cursor only on success or error-with-output-sent
```

No new exports. No interface changes to callers.

### New: IPC cleanup in `src/ipc.ts`

```typescript
function cleanupOldErrorFiles(errorDir: string, maxAgeDays: number): void;
```

Called internally every 60 poll iterations. Not exported.

### New: Archive retention in `src/agent-manager.ts`

Applied inside `createPreCompactHook` after archiving. Not a new export -- added to existing hook logic.

### New: Helm values in `charts/thekraken2/values.yaml`

```yaml
gitState:
  enabled: false
  repoUrl: ""
  branch: "main"
  credentialsSecret: ""  # K8s Secret name with key 'token' (HTTPS PAT)
```

### New: Entrypoint additions in `scripts/entrypoint.sh`

- Sender allowlist migration (old path to new PVC path)
- Git config, credential setup, clone/pull when `GIT_STATE_ENABLED=true`
- `git_state` section appended to `~/.tentacular/config.yaml` when enabled

## Risks / Trade-offs

**[Risk] Cursor retry loop on persistent agent failure.** If an agent consistently fails without sending output, the cursor never advances and the message retries indefinitely. Mitigation: the existing error handling returns `false` (triggering retry) but the message loop has natural backoff via `POLL_INTERVAL`. A max-retry counter could be added in the future if needed, but the current behavior is preferable to message loss.

**[Risk] Git clone fails on first boot.** If the state repo URL is wrong or the token is invalid, the pod fails to start. Mitigation: this is intentional -- `gitState.enabled=true` is an explicit opt-in, and failing silently would hide configuration errors. Clone failure produces a clear error in pod logs.

**[Risk] PVC 1Gi with git repo added.** The git state repo adds to PVC usage. Mitigation: the state repo is small (workflow source + metadata YAML). 1Gi is adequate. Monitor with `kubectl exec <pod> -- du -sh /app/data /app/store /app/groups`. The `local-path` provisioner does not support expansion, so a new PVC would be needed if capacity is exceeded.

**[Risk] Credential rotation.** If the GitHub PAT expires, git operations fail. Mitigation: K8s Secret can be updated without pod restart (mounted as volume). The entrypoint re-reads the token on each boot. For rotation without restart, the agent would need to re-read credentials -- not implemented, but pod restart is acceptable for this use case.

**[Risk] Non-fatal pull failure masks persistent repo issues.** The `|| true` on `git pull` means the pod starts with a stale checkout if the remote is unreachable. Mitigation: the agent can detect stale state by checking `git status` or `git log`. The deploy gate in tntc CLI (owned by the other instance) will also validate repo state before allowing deploys.

## Migration Plan

1. **Deploy Phase 1 + 2 + 2b together** (cursor fix, resource limits, persistence fixes) as a single Helm upgrade. All changes are additive -- new code paths, higher limits, moved file paths. No destructive schema changes.
2. **Deploy Phase 3 separately** (git-state). Requires: (a) git-state K8s Secret created with GitHub PAT, (b) state repo exists and is accessible. Phase 3 is gated on `gitState.enabled=false` by default, so the Helm upgrade is safe even without the secret.
3. **Rollback:** `helm rollback` to previous revision. All changes are additive. The sender allowlist migration copy is idempotent (skips if new path already exists). Resource limit reduction on rollback is safe (pod restarts with old limits).

## Open Questions

None. All interfaces confirmed via agent-relay with the other Claude Code instance.
