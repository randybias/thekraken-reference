# thekraken2

Slack bot for Mirantis running The Kraken AI assistant. Single Node.js process using `@anthropic-ai/claude-agent-sdk` in-process (no Docker-in-Docker). Deployed to Kubernetes via Helm chart.

## Architecture

Inbound Slack messages → SQLite store → message loop polls → `runAgent()` → Claude Agent SDK `query()` → response posted back to Slack. Each Slack thread gets its own isolated conversation session. Scheduled tasks run via IPC files written by the agent's stdio MCP server.

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Orchestrator: state, message loop, agent dispatch |
| `src/agent-manager.ts` | In-process `query()` runner, MessageStream, PreCompact hook |
| `src/agent-tools.ts` | Stdio MCP server (send_message, task CRUD) spawned per agent session |
| `src/channels/slack.ts` | Slack Socket Mode channel via `@slack/bolt` |
| `src/group-queue.ts` | Concurrency manager — per-group and per-thread queue slots |
| `src/ipc.ts` | IPC watcher: processes agent → host messages/tasks from filesystem |
| `src/task-scheduler.ts` | Runs scheduled tasks via `runAgent()` |
| `src/config.ts` | All config: paths, timeouts, MCP URL, trigger pattern |
| `src/db.ts` | SQLite: messages, sessions, thread_sessions, scheduled_tasks |
| `groups/{name}/CLAUDE.md` | Per-group memory injected as system prompt |
| `groups/global/CLAUDE.md` | Global memory appended to all non-main group prompts |
| `charts/thekraken2/` | Helm chart for Kubernetes deployment |
| `Dockerfile` | Multi-stage build: compile TS, bundle tntc CLI |

## Secrets

Set at runtime via environment variables or `.env` file:

| Variable | Purpose |
|----------|---------|
| `SLACK_BOT_TOKEN` | Slack bot OAuth token (`xoxb-...`) |
| `SLACK_APP_TOKEN` | Slack app-level token for Socket Mode (`xapp-...`) |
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
helm install thekraken2 ./charts/thekraken2 \
  --set secrets.slackBotToken=xoxb-... \
  --set secrets.slackAppToken=xapp-... \
  --set secrets.anthropicApiKey=sk-ant-... \
  --set mcp.url=http://tentacular-mcp:8080 \
  --set oidc.issuer=https://keycloak.example.com/realms/tentacular \
  --set oidc.clientId=thekraken2 \
  --set secrets.oidcClientSecret=...
```

Data (SQLite, IPC dirs, conversation archives) is persisted to a 1Gi PVC mounted at `/app/data`.

## Thread Support

Each Slack `thread_ts` gets its own queue slot (`chatJid|thread|thread_ts`), Claude session, and message cursor. The bot replies in-thread automatically. Threads run concurrently with the channel-level conversation.

## Group Registration

Groups are registered via IPC from the main group agent. The main group (folder `main`) has elevated privileges: can register new groups, schedule tasks for any group, request group metadata refresh.
