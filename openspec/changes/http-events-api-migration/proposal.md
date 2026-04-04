## Why

Socket Mode (WebSocket) is unreliable in production — silent zombie connections cause event loss via round-robin delivery (bolt-js #1151, #2113, #2496). The current workarounds (API polling fallback, watchdog timer, thread discovery) add ~250 lines of complexity, consume Slack rate limits (Tier 3, ~50 req/min), and introduce 10-second latency. Additionally, the bot has no record of what it sends, so pod restarts cause double-responses.

Slack's own recommendation for production: use HTTP Events API. It is stateless (Slack POSTs to your URL), has built-in retries, and eliminates polling entirely.

## What Changes

- **`src/db.ts`**: Add `outbound_messages` table with accessors for tracking every message the bot sends. Enables restart resilience by detecting prior replies.
- **`src/index.ts`**: Add outbound checks to `recoverPendingMessages()` and `processGroupMessages()` to skip threads where the bot already replied. Remove poll/reconnect wiring.
- **`src/channels/slack.ts`**: Rewrite from ~540 lines to ~200 lines. Remove all polling, thread discovery, and watchdog code. Add dual-mode Bolt constructor (`SLACK_MODE=http|socket`). Add outbound message tracking to `sendMessage()`.
- **`src/health.ts`**: Refactor health endpoint. HTTP mode uses Bolt `customRoutes`; Socket mode keeps standalone server. Remove poll-related staleness checks.
- **Helm chart**: Add Service, Ingress (Traefik + cert-manager TLS), `SLACK_MODE` configmap entry, `SLACK_SIGNING_SECRET` secret entry, NetworkPolicy ingress rule for Traefik.

## Capabilities

### New Capabilities
- `http-events-api`: Stateless HTTP transport for Slack events — Slack POSTs to `/slack/events`, eliminating WebSocket reliability issues
- `outbound-tracking`: SQLite-backed record of every outbound message — enables duplicate detection and restart resilience
- `dual-mode-transport`: `SLACK_MODE` env var switches between HTTP (production) and Socket Mode (local dev) without code changes
- `ingress-tls`: Traefik Ingress with cert-manager TLS for receiving Slack HTTP callbacks

### Removed Capabilities
- `polling-fallback`: API polling (`pollChannel`, `pollThread`, `pollAllChannels`, `pollActiveThreads`) — replaced by HTTP Events API push model
- `thread-discovery`: `discoverActiveThreads()` — events arrive via HTTP push, no discovery needed
- `watchdog`: `forceReconnect()`, `startWatchdog()` — no WebSocket connection to watch

### Modified Capabilities
- `health-endpoint`: Simplified — checks Slack connection and event recency only, no poll staleness metrics

## Impact

- **Reliability**: Eliminates WebSocket zombie connections, the primary source of missed events. HTTP Events API has Slack-managed retries.
- **Complexity**: Net ~-200 lines of application code. Removes polling, watchdog, and thread discovery machinery.
- **Latency**: Events arrive instantly via HTTP POST instead of 10-second poll intervals.
- **Rate limits**: Eliminates Tier 3 API polling consumption, freeing rate budget for actual bot operations.
- **Infrastructure**: Requires Ingress + TLS (already available: Traefik + cert-manager in eastus1 cluster). Adds a public HTTPS endpoint.
- **Security**: New attack surface (public HTTP endpoint). Mitigated by Slack request signing verification and Ingress-level TLS.
- **Rollout**: Zero-downtime migration possible via phased deployment (outbound tracking first, then transport switch).
