## Context

The Kraken v1 (thekraken) runs Claude agents inside Docker containers spawned by a DinD sidecar. The orchestrator (`index.ts`) sends prompts via stdin to `container-runner.ts`, which spawns `docker run` with volume mounts, IPC directories, and OneCLI credential injection. The container runs an `agent-runner` TypeScript process that invokes Claude Code CLI. Output is parsed from stdout via sentinel markers.

This architecture served NanoClaw's multi-channel personal assistant use case (isolated filesystem per group, custom skills per container). The Kraken v2 has different requirements: it is a Slack-only bot for Tentacular, where agents need MCP tool access (not filesystem access) and conversations are ephemeral (not persistent workspaces).

The Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) provides `query()` — a programmatic interface to Claude that accepts system prompts, tools, and MCP server configs, returning streaming results. This replaces the entire container pipeline with a single function call.

## Goals / Non-Goals

**Goals:**
- Replace container-runner + DinD with in-process Agent SDK `query()` calls
- Maintain per-group context isolation (each group gets its own CLAUDE.md and session)
- Connect agents to tentacular-mcp for K8s operations via MCP tool config
- Stream agent responses back to Slack as they arrive (not wait for completion)
- Keep the orchestrator's message loop and group queue intact

**Non-Goals:**
- Thread support (Phase 3)
- Kubernetes deployment (Phase 4)
- Multi-model support (only Claude via Agent SDK)
- Filesystem sandbox for agents (agents use MCP tools, not local files)
- Backwards compatibility with v1 container format

## Decisions

### 1. Agent SDK `query()` over Claude Messages API

**Choice:** Use `@anthropic-ai/claude-agent-sdk` `query()` instead of raw Anthropic Messages API.

**Rationale:** `query()` handles tool execution loops, MCP server connections, session management, and streaming natively. Using the Messages API would require reimplementing all of this. The SDK is the same engine that powers Claude Code.

**Alternative considered:** Raw `@anthropic-ai/sdk` with manual tool loop. Rejected — too much reimplementation for no benefit.

### 2. Session keyed by group folder (not thread)

**Choice:** One Agent SDK session per group, keyed by `group.folder`.

**Rationale:** This matches v1's one-container-per-group model and keeps Phase 2 focused. Thread-level sessions are Phase 3. The agent-manager interface is designed so Phase 3 can re-key to `(group, thread_ts)` without breaking the API.

### 3. MCP server as separate stdio process with file-based IPC

**Choice:** The MCP server (`agent-tools.ts`) runs as a separate stdio process spawned by the SDK. Communication between the MCP server and the host orchestrator uses file-based IPC (same pattern as NanoClaw, but local paths instead of container volume mounts). The MCP server is renamed from `nanoclaw` to `kraken`.

**Rationale:** The SDK spawns MCP servers as child processes — direct function calls from MCP tool handlers back to the host are not possible. File-based IPC is a proven pattern from NanoClaw that works within this constraint. The `send_message` tool gains a `threadTs` field in its payload. The `register_group` tool is removed (Slack channels are configured statically).

### 4. CLAUDE.md injection as system prompt prefix

**Choice:** Read `groups/{name}/CLAUDE.md` at query time and prepend it to the system prompt.

**Rationale:** Per-group persona and instructions are stored in CLAUDE.md files (inherited from NanoClaw). The Agent SDK accepts a system prompt parameter. Loading at query time (not at startup) means edits to CLAUDE.md take effect on the next message without restart.

### 5. Direct ANTHROPIC_API_KEY over OneCLI proxy

**Choice:** Use ANTHROPIC_API_KEY environment variable directly instead of OneCLI credential proxy.

**Rationale:** OneCLI was designed for container credential injection (intercepting HTTPS traffic via proxy). In-process SDK calls use the standard Anthropic client which reads ANTHROPIC_API_KEY. No proxy needed. The API key is a process-level secret, never exposed to agents (the SDK manages it internally).

### 6. MessageStream class ported from NanoClaw agent-runner

**Choice:** Port NanoClaw's `MessageStream` class and wrap it in an `AgentHandle` interface. GroupQueue modified to use AgentHandle instead of ChildProcess + filesystem IPC.

**Rationale:** MessageStream is a proven streaming abstraction from the existing codebase. Wrapping it in AgentHandle provides a clean interface boundary that GroupQueue can use without knowing whether the backend is a container or in-process SDK call.

## Risks / Trade-offs

**[Risk] Agent SDK memory usage scales with concurrent sessions** -> Mitigation: Limit concurrent sessions via MAX_CONCURRENT_SESSIONS config. Queue excess requests in GroupQueue (already exists). Monitor memory in Phase 4 deployment.

**[Risk] No filesystem sandbox — agent could theoretically use tools to access host** -> Mitigation: The only tools available are MCP tools from tentacular-mcp, which enforce their own RBAC. No shell, no filesystem tools. The Agent SDK's `allowedTools` config further restricts available tools per group.

**[Risk] ANTHROPIC_API_KEY in process memory** -> Mitigation: Standard practice for server-side SDK usage. In K8s, injected via Secret mount. Process memory is not accessible to agents (they run as SDK query contexts, not separate processes).

**[Risk] Streaming to Slack may hit rate limits** -> Mitigation: Buffer streaming output and post at intervals (e.g., every 1-2 seconds or every N tokens). Use `chat.update` to edit the most recent message in place rather than posting new messages per chunk.

## Migration Plan

1. Add `@anthropic-ai/claude-agent-sdk` to package.json
2. Create `src/agent-manager.ts` and `src/agent-tools.ts`
3. Update `src/index.ts` to use agent-manager instead of container-runner
4. Update `src/config.ts` to remove container config, add SDK config
5. Delete `src/container-runner.ts`, `src/container-runtime.ts`, `src/mount-security.ts`, `src/ipc.ts`
6. Delete `container/` directory
7. Remove `@onecli-sh/sdk` from package.json
8. Verify `npm run build` compiles
9. Test locally with Slack workspace

**Rollback:** This is a one-way migration on a fresh repo (thekraken2). No rollback needed — thekraken v1 remains operational independently.

## Open Questions

1. **Agent SDK session persistence:** Does the SDK support resuming sessions across process restarts? If not, conversation history resets on restart. Acceptable for eval phase but worth investigating.
2. **Streaming buffer strategy:** What is the optimal interval for posting streaming chunks to Slack? Too fast hits rate limits, too slow feels unresponsive. Needs empirical tuning.
3. **Tool filtering per group:** Should non-main groups have restricted MCP tool access? e.g., main group gets all tools, other groups get read-only tools only. Design the interface to support this even if not enforced initially.
