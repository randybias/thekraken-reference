## Phase 1: Outbound Message Tracking

### AC-1.1: Schema creation
- `outbound_messages` table is created by `initDB()` with all specified columns
- Both indexes exist after initialization
- Table creation is idempotent (IF NOT EXISTS)

### AC-1.2: Store outbound message
- `storeOutboundMessage()` inserts a row with correct values for all fields
- `sent_at` is ISO 8601 format
- `delivery_status` is either `'sent'` or `'failed'`
- On failure, `error` field contains the error string; `slack_ts` may be undefined

### AC-1.3: Query outbound messages
- `hasOutboundInThread()` returns `true` when outbound exists for (chatJid, threadTs)
- `hasOutboundInThread()` returns `false` when no outbound exists
- `hasOutboundInThread()` with `sinceIso` only considers messages after that timestamp
- `getLastOutboundInThread()` returns the most recent row or null

### AC-1.4: Unit tests
- All three functions tested with in-memory SQLite
- Tests cover: empty table, single message, multiple messages, time-bounded query, null thread_ts

---

## Phase 2: Restart Resilience

### AC-2.1: No double-response on recovery
- `recoverPendingMessages()` skips threads where `hasOutboundInThread()` returns true
- Cursor is advanced past skipped messages
- State is saved after skipping

### AC-2.2: No double-response on normal processing
- `processGroupMessages()` checks outbound before dispatching to agent
- If outbound exists after the last user message timestamp, processing is skipped

### AC-2.3: Unit tests
- Test recovery with prior outbound -> no agent dispatch
- Test recovery without prior outbound -> normal agent dispatch
- Test normal processing with prior outbound -> skip

---

## Phase 3: HTTP Events API

### AC-3.1: Polling code removed
- No references to `pollChannel`, `pollThread`, `pollAllChannels`, `pollActiveThreads` in codebase
- No references to `discoverActiveThreads`, `forceReconnect`, `startWatchdog`
- No polling constants (`POLL_INTERVAL_MS`, etc.) in codebase
- No polling state variables in `SlackChannel`

### AC-3.2: Dual-mode constructor
- `SLACK_MODE=http` creates Bolt App with `signingSecret`, `customRoutes`, `processBeforeResponse: true`
- `SLACK_MODE=socket` creates Bolt App with `socketMode: true`, `appToken`
- Default mode is `"http"` when `SLACK_MODE` is unset
- Both modes use the same `app.event('message', ...)` handler

### AC-3.3: Outbound tracking in sendMessage
- Every successful agent reply `chat.postMessage` stores outbound with status `'sent'` and the response `ts`
- Every failed agent reply `chat.postMessage` stores outbound with status `'failed'` and the error string
- Acknowledgment messages (e.g., "On it!") are NOT tracked in outbound table
- Outbound tracking failure does not prevent message delivery (log and continue)

### AC-3.4: Interface cleanup
- `SlackChannelOpts` no longer has `onReconnect` or `knownThreads`
- `SlackChannel` no longer has `lastPollTime()`
- All callers updated (no compile errors)

### AC-3.5: Net code reduction
- `slack.ts` is under 250 lines (down from ~540)
- Tests updated and passing

---

## Phase 4: Health Endpoint

### AC-4.1: HTTP mode health
- `createHealthRoute()` returns a valid Bolt `CustomRoute`
- Route path is `/healthz`
- Returns 200 `{"status":"ok","lastEvent":"..."}` when connected and event within 5 minutes
- Returns 503 `{"status":"degraded","reason":"..."}` when disconnected or stale

### AC-4.2: Socket mode health
- `startHealthServer()` still works for standalone mode
- Same health logic (connected + event recency)

### AC-4.3: No poll references
- Health checks do not reference polling, poll intervals, or poll staleness

### AC-4.4: Mode switching in index.ts
- HTTP mode: health route passed to Bolt constructor, no standalone server started
- Socket mode: `startHealthServer()` called, no Bolt custom route

---

## Phase 5: Helm Chart

### AC-5.1: Service
- `service.yaml` creates ClusterIP on port 3000
- Only created when `slack.mode == "http"`

### AC-5.2: Ingress
- `ingress.yaml` creates Traefik Ingress with `ingressClassName: traefik` and `cert-manager.io/cluster-issuer` annotation
- TLS configured with host and auto-provisioned secret
- Paths: `/slack/events` (Exact) and `/healthz` (Exact) — both routed to port 3000
- Only created when `ingress.enabled` and `slack.mode == "http"`

### AC-5.3: Values
- `slack.mode` defaults to `"http"`
- `ingress.enabled` defaults to `true`
- `ingress.host` defaults to `"kraken.eastus-dev1.ospo-dev.miralabs.dev"`
- `ingress.clusterIssuer` defaults to `"letsencrypt-prod"`

### AC-5.4: Secret and ConfigMap
- `SLACK_SIGNING_SECRET` in secret when `slack.mode == "http"`
- `SLACK_MODE` in configmap always

### AC-5.5: NetworkPolicy
- Ingress rule allows namespace `traefik` (selector: `kubernetes.io/metadata.name: traefik`) -> port 3000 when `slack.mode == "http"`
- Existing egress rules unchanged

### AC-5.6: Lint
- `helm lint charts/thekraken2/` passes with zero errors for both `slack.mode=http` and `slack.mode=socket`

---

## Phase 6: Slack App Configuration

### AC-6.1: Documentation
- `docs/events-api-setup.md` exists with step-by-step Slack admin UI instructions
- All required bot event subscriptions listed
- Sequencing requirement documented (Ingress + TLS before Request URL)

---

## Phase 7: Rollout

### AC-7.1: Rollout documentation
- `docs/events-api-rollout.md` exists with phased deployment steps
- Verification checklist covers: @mention, thread reply, ignored message, restart resilience, health endpoint
- Rollback procedure documented
