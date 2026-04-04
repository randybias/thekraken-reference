## Phase 1: Outbound Message Tracking (db.ts)

- [ ] 1.1 Add `outbound_messages` table creation to `initDB()` with schema: id, chat_jid, thread_ts, slack_ts, content, sent_at, delivery_status, error
- [ ] 1.2 Add indexes: `idx_outbound_thread` on (chat_jid, thread_ts), `idx_outbound_sent_at` on (sent_at)
- [ ] 1.3 Implement `storeOutboundMessage(chatJid, threadTs, slackTs, content, status, error?)` — insert row after every `chat.postMessage`
- [ ] 1.4 Implement `hasOutboundInThread(chatJid, threadTs, sinceIso?)` — returns boolean, true if any outbound exists in thread (optionally after timestamp)
- [ ] 1.5 Implement `getLastOutboundInThread(chatJid, threadTs)` — returns most recent outbound message row or null
- [ ] 1.6 Add unit tests for all three functions using in-memory SQLite

## Phase 2: Restart Resilience (index.ts)

- [ ] 2.1 In `recoverPendingMessages()`: before processing a recovered slot, check `hasOutboundInThread()` — if true, advance cursor and skip
- [ ] 2.2 In `processGroupMessages()`: before dispatching to agent, check `hasOutboundInThread()` with last user message timestamp — if true, skip
- [ ] 2.3 Add unit tests for double-response prevention logic

## Phase 3: HTTP Events API (slack.ts)

- [ ] 3.1 Remove polling functions: `pollChannel()`, `pollThread()`, `pollAllChannels()`, `pollActiveThreads()`
- [ ] 3.2 Remove thread discovery: `discoverActiveThreads()`
- [ ] 3.3 Remove watchdog: `forceReconnect()`, `startWatchdog()`
- [ ] 3.4 Remove polling state: `lastPolledTs`, `activeThreads`, `pollCycleCount`, `pollTimer`, `watchdogTimer`, `reconnecting`, `threadPollOffset`
- [ ] 3.5 Remove polling constants: `POLL_INTERVAL_MS`, `WATCHDOG_CHECK_MS`, `WATCHDOG_STALE_MS`, `THREAD_DISCOVERY_INTERVAL`, `MAX_THREADS_PER_CYCLE`
- [ ] 3.6 Add dual-mode Bolt constructor: `SLACK_MODE=http` uses `signingSecret` + `customRoutes` + `processBeforeResponse`; `SLACK_MODE=socket` uses `socketMode` + `appToken`
- [ ] 3.7 Integrate outbound tracking in `sendMessage()`: capture `result.ts` from `chat.postMessage`, call `storeOutboundMessage()` on success and failure. Only track agent replies, NOT ack messages (e.g., "On it!")
- [ ] 3.8 Remove `onReconnect` and `knownThreads` from `SlackChannelOpts`; remove `lastPollTime()` from `SlackChannel`
- [ ] 3.9 Update `slack.test.ts` for dual-mode constructor and removed interfaces
- [ ] 3.10 Verify `app.event('message', ...)` handler is unchanged — transport-agnostic

## Phase 4: Health Endpoint (health.ts)

- [ ] 4.1 Export `createHealthRoute()` returning a Bolt `CustomRoute` for `/healthz` — checks `slackConnected` and event recency (5 min threshold)
- [ ] 4.2 Keep `startHealthServer()` for Socket mode standalone HTTP server
- [ ] 4.3 Remove poll-related staleness checks from health logic
- [ ] 4.4 In `index.ts`: if `slackMode === 'http'`, pass health route to Bolt constructor; else call `startHealthServer()`
- [ ] 4.5 Update `health.test.ts` for new route format and removed poll checks

## Phase 5: Helm Chart Changes

- [ ] 5.1 Create `templates/service.yaml`: ClusterIP service on port 3000, conditional on `slack.mode == "http"`
- [ ] 5.2 Create `templates/ingress.yaml`: Traefik Ingress with cert-manager TLS, exact paths `/slack/events` and `/healthz`, conditional on `ingress.enabled` and `slack.mode == "http"`
- [ ] 5.3 Add to `values.yaml`: `slack.mode`, `ingress.enabled`, `ingress.host`, `ingress.clusterIssuer`, `secrets.slackSigningSecret`
- [ ] 5.4 Update `templates/secret.yaml`: add `SLACK_SIGNING_SECRET` conditional on `slack.mode == "http"`
- [ ] 5.5 Update `templates/configmap.yaml`: add `SLACK_MODE: {{ .Values.slack.mode }}`
- [ ] 5.6 Update `templates/networkpolicy.yaml`: add ingress rule allowing namespace `traefik` (selector: `kubernetes.io/metadata.name: traefik`) -> port 3000 when `slack.mode == "http"`. Use `ingressClassName: traefik` (confirmed on eastus1)
- [x] 5.7 ~~Verify signing secret at `~/dev-secrets/thekraken-slack.env`~~ — CONFIRMED: 32-char hex SLACK_SIGNING_SECRET present
- [ ] 5.8 Run `helm lint charts/thekraken2/` — zero errors for both `slack.mode=http` and `slack.mode=socket`

## Phase 6: Slack App Configuration (Manual — Document Only)

- [ ] 6.1 Document the manual Slack admin UI steps in `docs/events-api-setup.md`: enable Event Subscriptions, set Request URL, subscribe to bot events, verify URL challenge
- [ ] 6.2 Document required bot event subscriptions: message.channels, message.groups, message.im, message.mpim, app_mention, member_joined_channel, member_left_channel, channel_rename, channel_archive, channel_unarchive
- [ ] 6.3 Document sequencing requirement: Ingress + TLS must be live before configuring Request URL

## Phase 7: Rollout Procedure

- [ ] 7.1 Document rollout steps in `docs/events-api-rollout.md`: Step 1 (deploy outbound tracking, socket mode), Step 2 (deploy HTTP mode + Ingress), Step 3 (configure Slack), Step 4 (verify), Step 5 (cleanup)
- [ ] 7.2 Document verification checklist: send @mention, reply in thread, message without mention, kill pod + verify no double-response, check /healthz
- [ ] 7.3 Document rollback procedure: set `slack.mode=socket`, remove Ingress, disable Event Subscriptions in Slack UI
