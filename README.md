# The Kraken v2

A Slack bot for Mirantis that provides a natural-language conversational interface to the [Tentacular](https://github.com/randybias/tentacular) platform. Users interact with an AI assistant in Slack channels and threads to manage tentacles, query cluster state, schedule tasks, and perform general-purpose work.

Forked from [NanoClaw](https://github.com/qwibitai/nanoclaw). Stripped to Slack-only, Docker-in-Docker removed, replaced with in-process Claude Agent SDK `query()` calls.

## Architecture

```
Slack (Socket Mode)
        |
  Slack Bolt event handlers
        |
  Orchestrator (src/index.ts)
        |
  +-----------+     +------------------+
  | SQLite DB |     | Group Queue      |
  | (messages,|     | (per-channel and |
  |  sessions,|     |  per-thread      |
  |  tasks)   |     |  concurrency)    |
  +-----------+     +------------------+
                          |
                    Agent Manager (src/agent-manager.ts)
                          |
                    Claude Agent SDK query()
                          |
              +-----------+-----------+
              |                       |
        MCP: kraken             MCP: tentacular
        (stdio, task CRUD       (HTTP, cluster ops:
         + send_message)         wf_list, ns_list, ...)
```

Single Node.js process. No Docker containers, no DinD sidecar. The agent runs in-process via the Claude Agent SDK. A `MessageStream` (async iterable) keeps `isSingleUserTurn=false`, preventing the SDK from killing subagents prematurely. New Slack messages can be piped into the running session without spawning a new invocation.

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Orchestrator: Slack connection, message loop, routing |
| `src/agent-manager.ts` | In-process agent execution via SDK `query()` |
| `src/agent-tools.ts` | Stdio MCP server: send_message, task CRUD |
| `src/channels/slack.ts` | Slack Bolt channel (Socket Mode) |
| `src/db.ts` | SQLite: messages, sessions, thread_sessions, tasks, groups |
| `src/group-queue.ts` | Per-slot concurrency with idle timeout |
| `src/task-scheduler.ts` | Cron/interval/once task execution |
| `src/ipc.ts` | File-based IPC between agent tools and host |
| `src/config.ts` | Environment-driven configuration |
| `src/health.ts` | HTTP `/healthz` for Kubernetes probes |
| `groups/{name}/CLAUDE.md` | Per-group memory |
| `groups/global/CLAUDE.md` | Global memory (loaded for all non-main groups) |
| `charts/thekraken2/` | Helm chart for Kubernetes deployment |

## Quick Start (Development)

```bash
git clone git@github.com:randybias/thekraken2.git
cd thekraken2
npm install
```

Create a `.env` file:

```bash
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...
ANTHROPIC_API_KEY=sk-ant-...
# Optional: connect to Tentacular MCP server
TENTACULAR_MCP_URL=http://tentacular-mcp:8080
TENTACULAR_MCP_TOKEN=<bearer-token>
```

```bash
npm run build
npm start
# or for development with hot reload:
npm run dev
```

## Kubernetes Deployment

```bash
helm install thekraken2 ./charts/thekraken2 \
  --set secrets.slackBotToken=xoxb-... \
  --set secrets.slackAppToken=xapp-... \
  --set secrets.anthropicApiKey=sk-ant-... \
  --set mcp.url=http://tentacular-mcp:8080 \
  --set mcp.token=<bearer-token>
```

Single pod, no sidecar. Data persisted to a 1Gi PVC at `/app/data` (SQLite, group folders, session transcripts, IPC).

## Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `SLACK_BOT_TOKEN` | (required) | Slack Bot User OAuth Token |
| `SLACK_APP_TOKEN` | (required) | Slack App-Level Token (Socket Mode) |
| `ANTHROPIC_API_KEY` | (one required) | Anthropic API key |
| `CLAUDE_CODE_OAUTH_TOKEN` | (one required) | Claude subscription OAuth token |
| `ASSISTANT_NAME` | `Kraken` | Trigger word (`@Kraken`) |
| `TENTACULAR_MCP_URL` | (optional) | Tentacular MCP server URL |
| `TENTACULAR_MCP_TOKEN` | (optional) | Tentacular MCP bearer token |
| `MAX_CONCURRENT_AGENTS` | `5` | Max parallel agent invocations |
| `AGENT_IDLE_TIMEOUT` | `1800000` | Idle timeout before closing agent (ms) |
| `AGENT_TIMEOUT` | `1800000` | Max agent execution time (ms) |
| `TZ` | system | Timezone for scheduled tasks |

## Usage

Talk to the assistant with the trigger word (default: `@Kraken`):

```
@Kraken list all deployed tentacles
@Kraken what's the health status of the ai-news-roundup tentacle?
@Kraken schedule a daily cluster health check at 9am
```

### Thread Support

Each Slack thread gets its own conversation session. Context from one thread does not leak into another. Threads run concurrently with the parent channel conversation.

### Scheduled Tasks

```
@Kraken remind me every Monday at 9am to review the weekly metrics
@Kraken at 5pm today, check cluster health and report any issues
```

Three schedule types: `cron`, `interval`, `once`. All times are local timezone.

### Memory

Hierarchical CLAUDE.md memory system:
- `groups/global/CLAUDE.md` -- shared context for all groups
- `groups/{folder}/CLAUDE.md` -- per-channel memory
- `groups/{folder}/*.md` -- files created by the agent

The main group has elevated privileges: global memory writes, group registration, cross-group task scheduling.

## Differences from NanoClaw

| Aspect | NanoClaw | The Kraken v2 |
|--------|----------|---------------|
| Execution | Docker container per invocation | In-process SDK `query()` |
| Channel | Multi-channel (WhatsApp, Telegram, etc.) | Slack-only |
| Deployment | macOS launchd / systemd | Kubernetes (Helm chart) |
| MCP integration | None | Tentacular MCP for cluster ops |
| Thread model | No thread support | Per-thread conversation context |
| Identity | Personal assistant (`@Andy`) | Platform bot (`@Kraken`) |
| Credential mgmt | OneCLI gateway | Kubernetes Secrets |

## Requirements

- Node.js 20+
- Slack workspace with a configured Slack app (Socket Mode)
- Claude authentication (API key or OAuth token)
- Kubernetes cluster (for production deployment)

## License

Proprietary (Mirantis, Inc.)
