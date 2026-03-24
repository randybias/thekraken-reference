## 1. Dependencies

- [ ] 1.1 Add `@anthropic-ai/claude-agent-sdk` to package.json dependencies
- [ ] 1.2 Remove `@onecli-sh/sdk` from package.json dependencies
- [ ] 1.3 Run `npm install` and verify clean install

## 2. Config updates

- [ ] 2.1 Update `src/config.ts`: remove container-related exports (CONTAINER_IMAGE, CONTAINER_TIMEOUT, CONTAINER_MAX_OUTPUT_SIZE, MAX_CONCURRENT_CONTAINERS, ONECLI_URL, DOCKER_HOST)
- [ ] 2.2 Update `src/config.ts`: add ANTHROPIC_API_KEY, ANTHROPIC_MODEL, AGENT_TIMEOUT, MAX_CONCURRENT_SESSIONS, SESSION_IDLE_TIMEOUT exports
- [ ] 2.3 Update `src/config.ts`: add startup validation that ANTHROPIC_API_KEY is set
- [ ] 2.4 Update `.env.example` with new variables and remove container-related ones

## 3. Core implementation

- [ ] 3.1 Create `src/agent-tools.ts`: export `getMcpConfig(group)` returning MCP server config for Agent SDK, with tool filtering for main vs non-main groups
- [ ] 3.2 Create `src/agent-tools.ts`: export `loadSkillPrompt()` that reads bundled SKILL.md
- [ ] 3.3 Create `src/agent-manager.ts`: export `AgentManager` class with `query(group, prompt, opts)` method that calls Agent SDK `query()`
- [ ] 3.4 Implement session lifecycle in agent-manager: create session on first message, reuse on subsequent messages, key by `group.folder`
- [ ] 3.5 Implement CLAUDE.md loading: read `groups/{folder}/CLAUDE.md` at query time, use as system prompt
- [ ] 3.6 Implement streaming callback: emit partial responses via `onStream` callback parameter
- [ ] 3.7 Implement concurrency limiting: queue queries when MAX_CONCURRENT_SESSIONS reached
- [ ] 3.8 Implement idle session cleanup: destroy sessions after SESSION_IDLE_TIMEOUT of inactivity

## 4. Orchestrator integration

- [ ] 4.1 Update `src/index.ts`: replace `import { runContainerAgent }` with `import { AgentManager }` from agent-manager
- [ ] 4.2 Update `src/index.ts`: remove container-runtime imports (ensureContainerRuntimeRunning, cleanupOrphans)
- [ ] 4.3 Update `src/index.ts`: remove IPC watcher import and startup (startIpcWatcher)
- [ ] 4.4 Update `src/index.ts`: remove OneCLI initialization
- [ ] 4.5 Update `src/index.ts`: instantiate AgentManager at startup and use `agentManager.query()` in the message processing loop
- [ ] 4.6 Update `src/index.ts`: wire streaming callback to Slack message updates (edit-in-place with `chat.update`)

## 5. Deletion

- [ ] 5.1 Delete `src/container-runner.ts` and `src/container-runner.test.ts`
- [ ] 5.2 Delete `src/container-runtime.ts` and `src/container-runtime.test.ts`
- [ ] 5.3 Delete `src/mount-security.ts`
- [ ] 5.4 Delete `src/ipc.ts`
- [ ] 5.5 Delete `container/` directory (Dockerfile, agent-runner/, build.sh, skills/)

## 6. Verification

- [ ] 6.1 Run `npm run build` and verify zero compilation errors
- [ ] 6.2 Run `npm run typecheck` and verify zero type errors
- [ ] 6.3 Run `npm run lint` and fix any lint issues
- [ ] 6.4 Verify deleted files have no remaining imports across the codebase
