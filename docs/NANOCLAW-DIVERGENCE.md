# NanoClaw Divergence Report

This document captures all changes from the upstream [NanoClaw](https://github.com/qwibitai/nanoclaw) bot to The Kraken, for use in planning the re-architecture.

## Fork Point

- **Upstream repo:** https://github.com/qwibitai/nanoclaw
- **Fork commit:** `2f1d7fe` (Merge PR #1372 — fix diagnostics prompt)
- **Fork date:** 2026-03-24
- **NanoClaw version at fork:** 1.2.23

## Commit-by-Commit Changelog

Every commit since the fork point, oldest to newest.

| Hash | Message | Summary |
|------|---------|---------|
| `bc232b1` | feat: phase 0 — install Slack channel, add Agent SDK and Bolt deps | Port Slack channel from thekraken v1, add @anthropic-ai/claude-agent-sdk and @slack/bolt deps, remove @onecli-sh/sdk |
| `2054cce` | feat: phase 1 — Tentacular identity, Kraken persona, group config | Add The Kraken persona (groups/default/CLAUDE.md), bundle Tentacular skill reference, configure admin group |
| `d69ba73` | feat(phase2): replace DinD containers with in-process Claude Agent SDK | Core architecture rewrite: remove container-runner.ts, container-runtime.ts, mount-security.ts, remote-control.ts; add agent-manager.ts with in-process query(), agent-tools.ts stdio MCP server, MessageStream for multi-turn |
| `6d16bac` | feat(phase3): add per-thread conversation context for Slack threads | Each thread_ts gets isolated session + queue slot; thread_sessions table; concurrent thread processing |
| `434c43d` | docs: update CLAUDE.md to reflect architecture | Replace stale NanoClaw content with accurate description |
| `3794524` | docs: rewrite README for The Kraken architecture | Replace upstream NanoClaw README with Kraken-specific docs |
| `fae5609` | feat(phase4): K8s deployment, health endpoint, tests | Dockerfile, Helm chart, health.ts endpoint, NetworkPolicy, GitHub Actions docker-build workflow, 270 tests |
| `e361152` | fix: filter agent subprocess env, harden NetworkPolicy | HIGH-1 security fix: explicit env allowlist prevents SLACK_BOT_TOKEN/TENTACULAR_MCP_TOKEN leaking to agent subprocess |
| `3644d6c` | test: verify env filtering excludes host secrets from query() options | Security regression tests for env filtering |
| `3721c08` | chore: commit prettier reformats and env-filter security tests | Prettier formatting + additional env filter tests |
| `f93bfd5` | fix: auto-register Slack channels, fix Dockerfile for arm64 | Auto-register channels on first message; single-stage Dockerfile for arm64 native builds |
| `5794c66` | fix: threaded replies, persona, bot filtering, groups in image | Reply in threads via thread_ts; use app.event('message') instead of app.message(); bundle groups/ in Docker image |
| `9f81df2` | fix: agent-first persona, bundle groups in image | Rewrite persona: agent runs tools, reports in plain language, never tells users to run CLI |
| `86ed607` | fix: per-message threading, stale session recovery, bot filtering | Each top-level message gets own thread slot; clear stale Claude sessions; skip old messages on restart |
| `47abf35` | fix: explicit MCP tool guidance in persona, skip recovery on restart | CLAUDE.md lists MCP tools explicitly; recovery skips old messages |
| `5596bb6` | fix: socket mode stability, thread session migration | Extended Socket Mode timeouts; add thread_sessions migration for existing DBs |
| `0b86499` | feat: replace static bearer token with per-user OIDC device auth | Per-Slack-user OIDC tokens from Keycloak; user_tokens table; device auth flow; per-user RBAC enforcement |
| `7b46c96` | fix: skip trigger in threads, Slack bot token guidance | Thread replies don't require @mention; bot uses own token for Slack workflows |
| `e185a38` | fix: socket watchdog with catch-up polling | Detect dead Socket Mode connections (2min no-event); force reconnect + catch-up poll |
| `11140e5` | fix: watchdog catch-up polling with bootstrap channels | Bootstrap knownChannels from DB for catch-up polling |
| `4861ae0` | feat: API poller as reliable message backbone | conversations.history API poller (10s) as reliable backbone alongside Socket Mode; SQLite dedup via INSERT OR IGNORE |
| `9885680` | fix: remove all infrastructure jargon from persona | Never mention namespace, pod, DAG, container, YAML, scaffold, etc. to users |
| `ef88f9c` | fix: jargon-free persona, updated test notes | Rewrite persona: conversational interview flow, plain language summaries, business-term status |
| `9d54ac9` | fix: recovery enqueues per-thread slots | Recovery groups pending messages by actual slot key; prevent cross-thread mixing |
| `02dc062` | fix: persona — don't work around infra, send progress, reduce tool surface | Report infra issues instead of debugging; send progress every 2 min; hide platform-operator tools |
| `b90a81b` | chore: document Keycloak session timeout fix | SSO session idle fixed to 7 days |
| `06aaf08` | chore: session 3 test results | Workflow run, auth, persona all passing E2E |
| `107c220` | chore: note issue #19 | Kraken misattributed code bug as platform issue |
| `fb6c0f6` | chore: document rustfs root cause and skill gaps | Skill missing exoskeleton code patterns |
| `db1bbd6` | fix: build acknowledgement, smoke test validation | Persona: send ack when build starts; MUST run smoke test after deploy |
| `0a47509` | feat: bundle skill references in image | Dockerfile copies skills/tentacular/references/ for exoskeleton patterns |
| `66f6691` | fix: add maxTurns limit, bundle skill references | maxTurns: 200 prevents infinite tool loops; bundle references directory |
| `088371c` | chore: document successful build + smoke test | Rafay competitor monitor built and deployed successfully E2E |
| `13f3eb0` | chore: comprehensive issue summary and test status | 25 issues tracked, 14 fixed, 3 partial, 8 remaining |
| `c84896f` | chore: final session 4 test results | 16 passing, 3 blocked, 2 untested |
| `f18b970` | fix: hotfixes for issues #15, #24, #25 | Registry default from env; check wf_list before deploy; workspace on PVC not /tmp |
| `9cf5393` | chore: update hotfix status in test log | Status update |
| `1602f3a` | docs: workspace abstraction design document | Unify K8s namespace + Slack channel + permission group into "workspace" |
| `7e3c41d` | feat: start hook and stop hook | Start hook: acknowledge build requests immediately; Stop hook: replace jargon before sending to Slack |
| `a3d2e74` | chore: document start/stop hooks test results | Both hooks working |
| `7d5abff` | chore: session 5 observations | Jargon leak, wrong engine image, intro placement issues |
| `1bd987f` | fix: expand jargon filter, enforce tntc deploy | More jargon replacements; persona mandates tntc deploy |
| `340c9b6` | fix: re-stage OIDC and channel files after reset | Git staging fix |
| `00fab6f` | feat: reliability fixes + git-backed state integration | Defer cursor advancement until runAgent() completes (prevent message loss); bump to 4CPU/8Gi; move allowlist to PVC; git clone/pull in entrypoint for git-backed state |
| `0164426` | feat: HTTP Events API migration, skill updates, health/queue improvements | Replace Socket Mode with HTTP Events API for production; add Helm ingress/service; overhaul skill references; enhance health endpoint and group queues |
| `5872913` | style: prettier formatting | Final formatting pass |

## Architectural Summary

### Overall Transformation

NanoClaw is an open-source multi-channel AI chatbot that runs Claude agents in isolated Docker containers, supporting WhatsApp, Telegram, Discord, Gmail, Slack, and X. It uses a skills engine for extensibility, OneCLI for credential management, and runs on bare metal or Docker Sandboxes.

The Kraken is a purpose-built Slack bot for Tentacular that runs Claude agents in-process using the Agent SDK, integrates with the Tentacular MCP server for Kubernetes operations, uses per-user OIDC authentication via Keycloak, and deploys to Kubernetes via Helm. It shares NanoClaw's message-loop and SQLite storage DNA but replaces nearly every other subsystem.

### By Subsystem

---

#### 1. Channel/Transport Layer

**REMOVED:**
- WhatsApp channel (baileys-based, QR auth, LID translation, typing indicators)
- Telegram channel (grammY-based, agent swarms, thread support)
- Discord channel (thread support, approval buttons)
- Gmail channel (OAuth, polling)
- X/Twitter integration skill
- Multi-channel registry system (dynamic channel loading)
- Skills-as-branches channel fork infrastructure
- Fork-sync CI workflows

**ADDED:**
- Dual-mode Slack transport: HTTP Events API (production) and Socket Mode (local dev)
- Socket Mode watchdog: detects dead connections (2 min no-event), forces full reconnect
- conversations.history API poller (10s interval) as reliable message backbone
- Bootstrap active threads from recent channel history on startup
- Auto-register any channel the bot receives messages in
- User email resolution, outbound message tracking for restart resilience

**REWRITTEN:**
- Slack channel rewritten from scratch using `@slack/bolt` v4 (NanoClaw's Slack was a skill add-on)

---

#### 2. Agent Execution Model

**REMOVED:**
- Docker-in-Docker container execution (container-runner.ts, container-runtime.ts)
- Apple Container runtime support
- Mount security allowlist (mount-security.ts)
- Remote control (remote-control.ts)
- OneCLI SDK integration
- Credential proxy, container lifecycle management
- Container output size limiting

**ADDED:**
- In-process `query()` via `@anthropic-ai/claude-agent-sdk` (agent-manager.ts)
- `MessageStream` class: push-based async iterable keeping `isSingleUserTurn=false` for subagent teams
- `AgentHandle` interface: `sendMessage()` for follow-up messages, `close()` for graceful wind-down
- `PreCompact` hook for transcript archiving before context compaction
- `maxTurns: 200` limit to prevent infinite tool-use loops
- Start/stop hooks for UX (build acknowledgement, jargon filtering)
- Dual MCP server support per session: stdio kraken tools + HTTP tentacular-mcp
- Explicit env allowlist (security)

---

#### 3. Database/Storage

**RETAINED (evolved):**
- SQLite via better-sqlite3 for messages, sessions, scheduled tasks
- Message dedup via INSERT OR IGNORE

**ADDED:**
- `thread_sessions` table: per-thread Claude session isolation
- `outbound_messages` table: track sent messages for restart resilience
- `user_tokens` table: per-Slack-user OIDC tokens
- Conversation archive retention (max 100 per group)
- IPC error cleanup (7-day TTL)
- Cursor advancement deferred until runAgent() completes (prevents message loss on pod kill)

---

#### 4. Authentication/OIDC

**REMOVED:**
- Static shared bearer token for MCP access
- OneCLI credential proxy
- Claude setup-token OAuth flow

**ADDED:**
- Per-Slack-user OIDC device auth flow via Keycloak (src/oidc.ts)
- Token refresh with expiry management
- Transitive trust: bot acts AS the user (TNTC_ACCESS_TOKEN env var + disk cache)
- Per-user RBAC enforcement via MCP server

---

#### 5. Deployment/Helm

**REMOVED:**
- Bare metal / npm start deployment
- Docker Sandboxes support
- launchd/systemd service files
- /setup and /update-nanoclaw skills

**ADDED:**
- Full Helm chart: Deployment, PVC (1Gi), Secret, ConfigMap, NetworkPolicy, ServiceAccount, Namespace, Ingress, Service
- GitHub Actions docker-build.yml
- Multi-stage Dockerfile with tntc CLI bundling
- ARM64 native build support
- Git-backed state: entrypoint does git clone/pull

---

#### 6. MCP Integration (entirely new)

- Stdio MCP server (agent-tools.ts): send_message tool and task CRUD
- HTTP MCP connection to tentacular-mcp: workflow lifecycle, namespace management, health checks
- Per-user OIDC tokens passed as Bearer auth
- tntc CLI bundled in Docker image
- Bundled Tentacular skill guides agent tool usage

---

#### 7. Configuration

**REMOVED:** WhatsApp/Telegram/Discord/Gmail config, OneCLI config, Docker/Container runtime config, skills engine config

**ADDED:** SLACK_MODE, SLACK_SIGNING_SECRET, TENTACULAR_MCP_URL, OIDC_* vars, AGENT_TIMEOUT, AGENT_IDLE_TIMEOUT, GIT_STATE vars

---

#### 8. Message Routing/Queuing

**RETAINED:** Per-group message queue, SQLite-backed message cursor

**REWRITTEN:** Per-thread queue slots (chatJid|thread|thread_ts), concurrent thread processing, recovery groups by actual slot key

**ADDED:** Jargon filter on outbound, sender allowlist, outbound message dedup

---

#### 9. Scheduled Tasks

**RETAINED:** Cron-based task scheduler, IPC-based task CRUD

**CHANGED:** runContainerAgent() replaced with runAgent() (in-process), task CRUD exposed via stdio MCP tools

---

#### 10. IPC Mechanism

**REMOVED:** Container stdin/stdout IPC, Docker mount-based file sharing, remote control IPC

**RETAINED:** Filesystem IPC (agent writes JSON files, host-side watcher processes them)

**CHANGED:** IPC is now between stdio MCP child process and host, not Docker containers and host

---

#### 11. Group/Workspace Management

**RETAINED:** Group folder structure, global memory, main group privileges, dynamic registration

**ADDED:** Auto-register Slack channels on first message, bundled Tentacular skill per group, workspace path on PVC

---

#### 12. Skills Engine (REMOVED entirely)

All NanoClaw skills removed (Ollama, Apple Container, compact, reactions, voice, PDF, image vision, Slack formatting, claw CLI, etc.). Replaced with bundled Tentacular skill (SKILL.md + references/).

---

#### 13. Persona/UX (entirely new)

- Jargon-free: never mention namespace, pod, DAG, container, YAML, scaffold, pipeline, cron, gVisor
- Agent-first: bot runs tools and reports results; never tells users to run CLI commands
- Conversational interview flow for workflow design
- Progress updates during long builds
- Report infrastructure issues clearly instead of debugging them
- Mandatory smoke test after deploy

---

### Summary Statistics

- ~15 source files removed
- ~8 source files added
- ~12 source files heavily rewritten
- Full Helm chart added (10 templates)
- Dockerfile rewritten
- 48 Kraken-specific commits
- 319 tests

## Upstream Sync Assessment

### Current Upstream State (as of 2026-04-04)

- **NanoClaw version:** 1.2.49 (26 versions since fork)
- **Upstream commits since fork:** 278
- **Files changed upstream:** 72 (+6063/-1242)
- **Files in direct conflict:** 13 files modified by both sides

### Risk: VERY HIGH

The repos have diverged architecturally. Key conflicts:

1. **Agent execution model is fundamentally incompatible.** Upstream spawns Docker containers; Kraken runs Agent SDK in-process. Cannot merge without choosing one.
2. **13 files have guaranteed merge conflicts** including index.ts (770 vs 935 lines, both heavily rewritten).
3. **Kraken deleted 7 core files** that upstream continues to develop (container-runner.ts got script execution, mount-security.ts got hardening).
4. **Dependency trees diverged significantly.**

### Notable Upstream Features (potential cherry-picks)

1. Reply/quoted message context (2026-04-02)
2. Stale session auto-recovery (2026-04-01)
3. Session artifact cleanup (2026-04-05)
4. Agent SDK upgrade to 0.2.92 with 1M context (2026-04-04)
5. ~~Markdown message formatting (2026-03-10)~~ — superseded by native Block Kit formatter (`src/slack-formatter.ts`)
6. Script execution in scheduled tasks (2026-03-18)

### Recommendation

**Do not attempt a git merge/rebase sync.** Instead:
- Cherry-pick specific features manually (adapting to Agent SDK model)
- Track upstream for ideas/patterns but treat as independent fork
- NanoClaw's own `feat/chat-sdk-integration` branch exists but is incomplete (10 commits, behind main)
