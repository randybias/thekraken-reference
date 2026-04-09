# The Kraken

> **Status: Experimental** — The Kraken is functional but expected to undergo re-architecture. APIs, configuration, and deployment patterns may change.

The Kraken is the conversational Slack interface for the [Tentacular](https://github.com/randybias/tentacular) platform. Users interact with an AI assistant in Slack channels and threads to build, deploy, and manage automated workflows using natural language.

Forked from [NanoClaw](https://github.com/qwibitai/nanoclaw) by [Gavriel/QwibitAI](https://github.com/qwibitai). Substantially rewritten: stripped to Slack-only, Docker-in-Docker execution model removed, replaced with in-process [Claude Agent SDK](https://docs.anthropic.com/en/docs/claude-code/sdk) `query()` calls.

## Architecture

```
Slack (HTTP Events API / Socket Mode)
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

## Key Differences from NanoClaw

| Aspect | NanoClaw | The Kraken |
|--------|----------|------------|
| Execution | Docker container per invocation | In-process SDK `query()` |
| Channels | Multi-channel (WhatsApp, Telegram, Discord, Gmail) | Slack-only |
| Deployment | macOS launchd / systemd | Kubernetes (Helm chart) |
| MCP integration | None | Tentacular MCP for cluster ops |
| Thread model | No thread support | Per-thread conversation context |
| Identity | Personal assistant | Platform bot (`@The Kraken`) |
| Authentication | OneCLI gateway | OIDC (Keycloak) with transitive trust |
| Transport | Socket Mode only | HTTP Events API (production) + Socket Mode (dev) |
| Scheduling | None | Cron/interval/once task scheduler |
| Message formatting | Plain text | Automatic Block Kit (tables, code blocks, structured cards) |

## Quick Start (Development)

```bash
git clone git@github.com:randybias/thekraken.git
cd thekraken
npm install
```

Create a `.env` file (see `.env.example`):

```bash
SLACK_BOT_TOKEN=xoxb-...
SLACK_APP_TOKEN=xapp-...       # Socket Mode (local dev)
ANTHROPIC_API_KEY=sk-ant-...
```

```bash
npm run build
npm start
# or for development with hot reload:
npm run dev
```

## Kubernetes Deployment

```bash
helm install thekraken ./charts/thekraken \
  --set secrets.slackBotToken=xoxb-... \
  --set secrets.anthropicApiKey=sk-ant-... \
  --set mcp.url=http://tentacular-mcp:8080 \
  --set oidc.issuer=https://keycloak.example.com/realms/tentacular \
  --set oidc.clientId=thekraken \
  --set secrets.oidcClientSecret=...
```

Single pod, no sidecar. Data persisted to a 1Gi PVC (SQLite, group folders, session transcripts, IPC).

## Versioning

The Kraken participates in **lockstep versioning** with the Tentacular platform repos. All repos are tagged with the same version number for every release. See the [release process](https://github.com/randybias/tentacular-docs) for details.

## Requirements

- Node.js 22+
- Slack workspace with a configured Slack app
- Anthropic API key or Claude subscription OAuth token
- Kubernetes cluster (for production deployment)

## License

Dual-licensed:

- **[LICENSE](LICENSE)** (MIT) — covers the original NanoClaw codebase (Copyright 2025 Gavriel)
- **[LICENSE2](LICENSE2)** (Proprietary) — covers all modifications and additions made by Mirantis, Inc. from the NanoClaw fork point forward

Originally forked from [NanoClaw](https://github.com/qwibitai/nanoclaw) at commit `2f1d7fe` (2026-03-24, v1.2.23).
