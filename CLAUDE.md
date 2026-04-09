# thekraken

**Status: Experimental** — The Kraken is a working Slack bot for Tentacular but is expected to undergo significant re-architecture. APIs, configuration, and deployment patterns may change without notice.

The Kraken is the conversational Slack interface for the [Tentacular](https://github.com/randybias/tentacular) platform. Single Node.js process using `@anthropic-ai/claude-agent-sdk` in-process (no Docker-in-Docker). Deployed to Kubernetes via Helm chart. Forked from [NanoClaw](https://github.com/qwibitai/nanoclaw).

## Versioning

The Kraken participates in **lockstep versioning** with the other Tentacular repos. All repos are tagged with the same version number for every release (e.g., `v0.8.0`). See the workspace-level `CLAUDE.md` for the full release process.

**Note:** Prior to v0.8.0, The Kraken used independent versioning (`0.1.0-rc.x`). All pre-0.8.0 versions are superseded.

## Architecture

Inbound Slack messages → SQLite store → message loop polls → `runAgent()` → Claude Agent SDK `query()` → response posted back to Slack. Each Slack thread gets its own isolated conversation session. Scheduled tasks run via IPC files written by the agent's stdio MCP server.

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Orchestrator: state, message loop, agent dispatch |
| `src/agent-manager.ts` | In-process `query()` runner, MessageStream, PreCompact hook |
| `src/agent-tools.ts` | Stdio MCP server (send_message, task CRUD) spawned per agent session |
| `src/slack-formatter.ts` | Markdown-to-Block Kit formatter (pure function, no side effects) |
| `src/slack-cards.ts` | Structured card builders for enclave, workflow, health, auth responses |
| `src/channels/slack.ts` | Slack channel via `@slack/bolt` (HTTP Events API or Socket Mode) |
| `src/group-queue.ts` | Concurrency manager — per-group and per-thread queue slots |
| `src/ipc.ts` | IPC watcher: processes agent → host messages/tasks from filesystem |
| `src/task-scheduler.ts` | Runs scheduled tasks via `runAgent()` |
| `src/config.ts` | All config: paths, timeouts, MCP URL, trigger pattern |
| `src/db.ts` | SQLite: messages, sessions, thread_sessions, scheduled_tasks, outbound_messages |
| `groups/{name}/CLAUDE.md` | Per-group memory injected as system prompt |
| `groups/global/CLAUDE.md` | Global memory appended to all non-main group prompts |
| `charts/thekraken/` | Helm chart for Kubernetes deployment |
| `Dockerfile` | Multi-stage build: compile TS, bundle tntc CLI |

## Secrets

Set at runtime via environment variables or `.env` file:

| Variable | Purpose |
|----------|---------|
| `SLACK_BOT_TOKEN` | Slack bot OAuth token (`xoxb-...`) |
| `SLACK_APP_TOKEN` | Slack app-level token for Socket Mode (`xapp-...`) — only needed when `SLACK_MODE=socket` |
| `SLACK_SIGNING_SECRET` | Slack signing secret for HTTP Events API — only needed when `SLACK_MODE=http` |
| `SLACK_MODE` | Slack transport: `http` (Events API, production default) or `socket` (Socket Mode, local dev) |
| `ANTHROPIC_API_KEY` | Anthropic API key |
| `TENTACULAR_MCP_URL` | URL of tentacular-mcp in-cluster server (optional) |
| `OIDC_ISSUER` | Keycloak realm URL (e.g. `https://keycloak.example.com/realms/tentacular`) |
| `OIDC_CLIENT_ID` | OIDC confidential client ID |
| `OIDC_CLIENT_SECRET` | OIDC confidential client secret |

## Development

```bash
npm run build        # Compile TypeScript to dist/
npm run dev          # Run with hot reload (tsx watch)
npm test             # Run test suite (vitest)
npx tsc --noEmit     # Type check
```

## Kubernetes Deployment

```bash
helm install thekraken ./charts/thekraken \
  --set secrets.slackBotToken=xoxb-... \
  --set secrets.slackAppToken=xapp-... \
  --set secrets.anthropicApiKey=sk-ant-... \
  --set mcp.url=http://tentacular-mcp:8080 \
  --set oidc.issuer=https://keycloak.example.com/realms/tentacular \
  --set oidc.clientId=thekraken \
  --set secrets.oidcClientSecret=...
```

Data (SQLite, IPC dirs, conversation archives) is persisted to a 1Gi PVC mounted at `/app/data`.

## Thread Support

Each Slack `thread_ts` gets its own queue slot (`chatJid|thread|thread_ts`), Claude session, and message cursor. The bot replies in-thread automatically. Threads run concurrently with the channel-level conversation.

## Block Kit Formatting

All outbound messages are automatically converted from markdown to Slack Block Kit. The formatter (`src/slack-formatter.ts`) translates markdown tables, headers, code blocks, and lists into native Slack blocks (sections, code blocks, rich text lists). No agent-side changes are needed -- raw markdown responses are formatted transparently in the pipeline.

Structured cards are available for common response types via the `send_message` MCP tool's `card_type` and `card_data` parameters. Supported card types: enclave list, workflow status, health summary, and auth prompt. Auth prompts are posted as ephemeral messages (visible only to the requesting user) when sent in channels.

## Slack Transport Modes

The bot supports two Slack transports controlled by `SLACK_MODE`:

- **`http`** (default, production): Slack POSTs events to `https://kraken.eastus-dev1.ospo-dev.miralabs.dev/slack/events`. Requires `SLACK_SIGNING_SECRET`. Bolt runs an HTTP server on port 3000. Ingress + TLS required.
- **`socket`** (local dev): Uses WebSocket via `SLACK_APP_TOKEN`. No Ingress needed. Standalone health server on port 3000.

See `docs/slack-events-api-setup.md` for Slack app configuration and `docs/events-api-rollout.md` for deployment and rollback procedures.

## Group Registration

Groups are registered via IPC from the main group agent. The main group (folder `main`) has elevated privileges: can register new groups, schedule tasks for any group, request group metadata refresh.
