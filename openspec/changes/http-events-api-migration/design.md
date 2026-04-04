## Context

The Kraken v2 is a single Node.js process connecting to Slack via Socket Mode (WebSocket) with an API polling fallback. Socket Mode suffers from silent zombie connections. The bot has no outbound message tracking, so restarts cause double-responses. The eastus1 cluster has Traefik ingress and cert-manager with `letsencrypt-prod` ClusterIssuer.

## Goals / Non-Goals

**Goals:**
- Replace Socket Mode + polling with HTTP Events API as the production transport
- Track all outbound messages in SQLite for duplicate detection
- Make pod restarts safe (no double-responses)
- Support dual-mode operation (HTTP for prod, Socket for local dev)
- Expose bot via Ingress with TLS for Slack HTTP callbacks
- Phased rollout: outbound tracking can land independently before transport switch

**Non-Goals:**
- Horizontal scaling (still single instance due to SQLite)
- Removing Socket Mode entirely (kept for local dev)
- Changing the agent dispatch or message processing logic
- Changing the Slack app's OAuth scopes or bot permissions

## Decisions

### 1. Outbound message tracking schema

**Choice:** New `outbound_messages` table in SQLite with columns: id, chat_jid, thread_ts, slack_ts, content, sent_at, delivery_status, error. Indexed on (chat_jid, thread_ts) and (sent_at).

**Rationale:** Minimal schema that answers the key question: "did we already reply in this thread?" The chat_jid + thread_ts composite is the natural lookup key. Storing content and error enables debugging. The sent_at index supports time-bounded queries and future cleanup.

**Important:** Only agent replies are tracked in the outbound table. Acknowledgment messages (e.g., "On it!") are NOT stored, because `hasOutboundInThread()` returning true for an ack would prevent the actual agent reply after restart.

### 2. Dual-mode Bolt constructor

**Choice:** `SLACK_MODE` env var controls transport. `"http"` (default) creates a standard Bolt App with `signingSecret` and `customRoutes`. `"socket"` creates a Bolt App with `socketMode: true` and `appToken`. Same `app.event('message', ...)` handler for both.

**Rationale:** Bolt 4.6.0 (already installed) natively supports both modes. The event handler is transport-agnostic — only the constructor differs. This lets developers run Socket Mode locally without infrastructure, while production uses HTTP.

### 3. Health endpoint architecture

**Choice:** In HTTP mode, health is a Bolt `customRoute` on `/healthz` served by the same port 3000. In Socket mode, health is a standalone `http.createServer` on port 3000 (existing pattern).

**Rationale:** HTTP mode already has Bolt's HTTP server running — no need for a second server. Socket mode has no HTTP server, so it needs the standalone one. Both expose `/healthz` on port 3000, so Kubernetes probes work identically.

### 4. Ingress and TLS

**Choice:** Traefik Ingress with cert-manager `letsencrypt-prod` ClusterIssuer. Host: `kraken.eastus-dev1.ospo-dev.miralabs.dev`. Two paths exposed: `/slack/events` (Exact) for Slack callbacks and `/healthz` (Exact) for external monitoring.

**Rationale:** Follows the tentacular-mcp Ingress pattern. Exact path matches minimize attack surface. cert-manager handles TLS provisioning and renewal automatically. `/healthz` exposed via Ingress enables external uptime monitoring — K8s probes bypass Ingress (pod IP direct) but external tools need the public URL.

**TLS provisioning note:** cert-manager uses HTTP-01 challenge, so the Ingress must be reachable before the cert is issued. Deploy Ingress first, wait for cert (30-60 seconds), then configure Slack's Request URL.

### 5. Phased rollout strategy

**Choice:** Three deployment steps: (1) Deploy outbound tracking with `slack.mode=socket`, (2) Deploy HTTP mode code with signing secret and Ingress, (3) Configure Slack Event Subscriptions in admin UI.

**Rationale:** Step 1 validates the schema migration and tracking logic without changing the transport. Step 2 makes the HTTP endpoint available for Slack's URL verification challenge. Step 3 enables event delivery. Brief gap (~2 minutes) during Step 3 where no events are received — acceptable for a dev bot.

### 6. Request signing verification

**Choice:** Use Bolt's built-in `signingSecret` parameter. Slack signs every HTTP request with HMAC-SHA256 using the app's Signing Secret. Bolt verifies automatically.

**Rationale:** This is Slack's standard security model for HTTP Events API. No custom middleware needed — Bolt handles it. The signing secret is already available in the Slack app's Basic Information page.

## Interface Changes

### Updated `SlackChannelOpts` (architect-validated)
```typescript
export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  knownChannelIds?: string[];
  /** Bolt CustomRoute for /healthz — provided by health.ts in HTTP mode. */
  healthRoute?: CustomRoute;
  // REMOVED: onReconnect (no watchdog in HTTP mode, no polling in either mode)
  // REMOVED: knownThreads (no thread polling)
}
```

### Updated `SlackChannel` (architect-validated)
```typescript
export interface SlackChannel {
  name: string;
  connect(): Promise<void>;
  sendMessage(channelId: string, text: string, threadTs?: string): Promise<void>;
  isConnected(): boolean;
  ownsJid(jid: string): boolean;
  setTyping(channelId: string, isTyping: boolean): Promise<void>;
  disconnect(): Promise<void>;
  lastEventTime(): number;
  // REMOVED: lastPollTime() — no polling
}
```

### New exports from `src/db.ts` (architect-validated)
```typescript
export function storeOutboundMessage(
  chatJid: string,
  threadTs: string | null,
  slackTs: string | undefined,
  content: string,
  status: 'sent' | 'failed',
  error?: string,
): void;

export function hasOutboundInThread(
  chatJid: string,
  threadTs: string,
  sinceIso?: string,
): boolean;

export function getLastOutboundInThread(
  chatJid: string,
  threadTs: string,
): { slack_ts: string; content: string; sent_at: string } | undefined;
```

### New exports from `src/health.ts` (architect-validated)
```typescript
export function createHealthRoute(): CustomRoute;  // For HTTP mode
export function startHealthServer(): void;          // For Socket mode (unchanged)
```

### Modified factory: `createSlackChannel()` (architect-validated)
- Reads `SLACK_MODE` to determine constructor path
- HTTP mode: reads `SLACK_BOT_TOKEN` + `SLACK_SIGNING_SECRET` (`SLACK_APP_TOKEN` not needed)
- Socket mode: reads `SLACK_BOT_TOKEN` + `SLACK_APP_TOKEN` (`SLACK_SIGNING_SECRET` not needed)
- Accepts optional `healthRoute` parameter via `SlackChannelOpts` — passed to Bolt `customRoutes` in HTTP mode
- Health module stays decoupled from Slack module: `index.ts` creates the route and passes it in

Wiring in `index.ts`:
```typescript
const slackMode = process.env.SLACK_MODE || 'http';
const healthRoute = slackMode === 'http' ? createHealthRoute() : undefined;

if (slackMode !== 'http') {
  startHealthServer(); // standalone for socket mode
}

const slackChannel = createSlackChannel({
  ...channelOpts,
  healthRoute, // undefined in socket mode, CustomRoute in HTTP mode
});
```

### New env vars
- `SLACK_MODE` — `"http"` (default) or `"socket"`
- `SLACK_SIGNING_SECRET` — required for HTTP mode

## Risks / Trade-offs

**[Risk] Public HTTP endpoint increases attack surface** -> Mitigation: Slack request signing verification (HMAC-SHA256), exact path match on Ingress, NetworkPolicy restricting ingress to Traefik only.

**[Risk] Brief event gap during Slack config switch (~2 min)** -> Mitigation: Acceptable for dev/eval bot. Schedule during low-traffic period.

**[Risk] cert-manager TLS provisioning delay on first deploy** -> Mitigation: Deploy Ingress before configuring Slack. Verify TLS is live before setting Event Subscription URL.

**[Risk] Slack retries on slow responses (3-second timeout)** -> Mitigation: `processBeforeResponse: true` in Bolt config acknowledges the event before processing. Long-running agent work happens asynchronously.

**[Risk] Event loss on crash with `processBeforeResponse: true`** -> If the Node.js process crashes after acking Slack but before processing, the event is lost (Slack already got the 200 and won't retry). Mitigation: outbound tracking + restart resilience (Phase 2) handles this — on restart, `recoverPendingMessages()` picks up unprocessed messages from the Slack API.

**[Resolved] Traefik namespace** -> Confirmed: namespace `traefik`, selector `kubernetes.io/metadata.name: traefik`. Pod: `traefik-797f858d5b-vbxcm`. Existing ingresses (`mcp.*`, `auth.*`) use `ingressClassName: traefik` with valid TLS.

**[Resolved] Signing secret** -> Confirmed at `~/dev-secrets/thekraken-slack.env` with `SLACK_SIGNING_SECRET=...` (32-char hex).
