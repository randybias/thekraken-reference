## Why

The Apr 3-4 E2E testing session revealed a P0 message-loss bug (cursor advances before agent processing), insufficient resource limits for 30 concurrent agents, and state that doesn't survive redeployments. Additionally, the Kraken needs container-side support for the git-backed state initiative to enable disaster recovery and cross-agent continuity.

## What Changes

- **Fix cursor-before-processing bug (P0)**: Defer `lastAgentTimestamp` advancement in `src/index.ts` from before `runAgent()` to after successful output. Prevents permanent message loss when pod is killed mid-processing.
- **Bump resource limits**: Increase from 500m/512Mi to 4000m/8Gi to support MAX_CONCURRENT_AGENTS=30. Cluster has ample headroom.
- **Move sender allowlist to PVC**: `~/.config/thekraken/sender-allowlist.json` is on container filesystem and lost on redeploy. Move to `/app/data/.config/thekraken/`.
- **Add IPC error file cleanup**: `/app/data/ipc/errors/` accumulates failed files forever. Add 7-day TTL cleanup.
- **Add conversation archive retention**: `/app/groups/<folder>/conversations/` grows unbounded. Cap at 100 files per group, delete oldest.
- **Add git to Docker image**: Install git package for git-backed state operations.
- **Add Helm support for git-state**: New `gitState` values section, deployment volume/mount for credentials, configmap env vars, networkpolicy SSH egress.
- **Add entrypoint git initialization**: Clone state repo on first boot, pull on restart, write `git_state` config to `~/.tentacular/config.yaml` for tntc CLI.

## Capabilities

### New Capabilities
- `cursor-safety`: Deferred cursor advancement with success/error/output-sent semantics for message processing reliability
- `redeploy-resilience`: All mutable state survives pod restarts, redeployments, and Helm upgrades via PVC persistence
- `git-state-integration`: Container-side support for git-backed state repo (clone, pull, credentials, tntc config)
- `resource-scaling`: Resource limits scaled for 30 concurrent agents with cluster headroom

### Modified Capabilities
<!-- No existing specs to modify - this is a fresh OpenSpec setup -->

## Impact

- **src/index.ts**: Cursor advancement logic rewritten (lines 243-508)
- **src/config.ts**: SENDER_ALLOWLIST_PATH moved to PVC-backed path
- **src/ipc.ts**: New periodic cleanup function for error files
- **src/agent-manager.ts**: Archive retention logic added to PreCompact hook
- **Dockerfile**: git package added to image
- **charts/thekraken2/values.yaml**: Resource limits bumped, gitState section added
- **charts/thekraken2/templates/**: deployment.yaml, configmap.yaml, networkpolicy.yaml updated for git-state
- **scripts/entrypoint.sh**: Allowlist migration, git clone/pull, tntc git_state config
- **Cross-repo dependency**: Phase 3 deploy gate requires CLI changes from tentacular repo (git_state config field in config.go). Coordinated via agent-relay with e2e_tester_manager instance.
