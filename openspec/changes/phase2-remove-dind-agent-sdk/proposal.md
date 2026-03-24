## Why

The Kraken v1 runs Claude agents in Docker-in-Docker sidecar containers. This adds operational complexity (DinD sidecar, container image builds, IPC via filesystem, volume mount security), doubles resource consumption, and creates a cold-start penalty on every message. Replacing DinD with in-process `@anthropic-ai/claude-agent-sdk` `query()` calls eliminates the container layer entirely — single process, no sidecar, no IPC, no image builds.

## What Changes

- **New `src/agent-manager.ts`**: Replaces `container-runner.ts`. Manages in-process Claude Agent SDK sessions via `query()`. Handles prompt construction, session lifecycle (create/resume/destroy), streaming output back to Slack, and per-group CLAUDE.md injection.
- **New `src/agent-tools.ts`**: Defines MCP tool configurations passed to `query()` — connects the agent to tentacular-mcp for K8s operations. Replaces the container-mounted skills approach.
- **Delete `src/container-runner.ts`**: No longer needed — agents run in-process.
- **Delete `src/container-runtime.ts`**: Docker runtime abstraction is unnecessary.
- **Delete `src/mount-security.ts`**: Volume mount validation is irrelevant without containers.
- **Delete `src/ipc.ts`**: IPC file watcher is replaced by direct function calls from agent-manager.
- **Delete `container/` directory**: Dockerfile, agent-runner, build.sh, container skills — all replaced by in-process SDK.
- **Add `@anthropic-ai/claude-agent-sdk` dependency** to package.json.
- **Remove `@onecli-sh/sdk` dependency**: OneCLI credential proxy is replaced by direct ANTHROPIC_API_KEY env var (or MCP-issued token).
- **Update `src/index.ts`**: Replace `runContainerAgent()` calls with `agentManager.query()`. Remove container-runtime startup, orphan cleanup, IPC watcher.
- **Update `src/config.ts`**: Remove container-related config (CONTAINER_IMAGE, CONTAINER_TIMEOUT, CONTAINER_MAX_OUTPUT_SIZE, ONECLI_URL, MAX_CONCURRENT_CONTAINERS, DOCKER_HOST). Add ANTHROPIC_API_KEY, ANTHROPIC_MODEL.

## Capabilities

### New Capabilities
- `agent-manager`: In-process Claude Agent SDK session management — create sessions, send queries via `query()`, stream responses, manage per-group context and CLAUDE.md injection, handle errors and timeouts
- `agent-tools`: MCP tool configuration for Claude agents — tentacular-mcp connection, tool filtering per group permissions, tool safety classification

### Modified Capabilities
- `env-config`: **BREAKING** — removes OneCLI/container env vars, adds ANTHROPIC_API_KEY and ANTHROPIC_MODEL

## Impact

- **Architecture**: Shifts from multi-process (Node.js orchestrator + Docker containers + DinD sidecar) to single-process (Node.js with in-process SDK calls). This is the most significant architectural change in the entire pivot.
- **Dependencies**: adds `@anthropic-ai/claude-agent-sdk`, removes `@onecli-sh/sdk`
- **Deleted code**: ~800 lines across container-runner.ts, container-runtime.ts, mount-security.ts, ipc.ts, plus the entire container/ directory
- **New code**: ~200-300 lines in agent-manager.ts and agent-tools.ts
- **Security model**: Container sandboxing is replaced by SDK-level tool permissions. The agent no longer has filesystem access to the host — it only has the tools explicitly configured in agent-tools.ts.
- **Deployment**: No DinD sidecar needed in K8s. Single container deployment (Phase 4).
- **Groups/memory**: Per-group isolation moves from filesystem mounts to in-memory context separation in agent-manager.ts. Each group's CLAUDE.md is loaded and injected as system prompt context.
