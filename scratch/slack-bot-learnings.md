# Slack Bot Reliability Learnings

Captured during The Kraken v2 E2E testing. These apply to any production
Slack bot, not just The Kraken.

## Socket Mode Is Not Reliable

Socket Mode (WebSocket) is convenient (no public endpoint needed) but
fundamentally unreliable for production:

- WebSocket connections die silently — no disconnect event, no error
- Events stop flowing but the connection appears healthy
- Reconnects succeed at WebSocket level but events still don't arrive
- Multiple connections cause round-robin event delivery (bolt-js#1151) —
  if old connections aren't fully torn down, Slack splits events between
  them, causing ~50% message loss
- No event replay — events during dead windows are lost forever

### What works
- **API polling as reliable backbone** — poll `conversations.history`
  every 10 seconds. Socket Mode can still provide sub-second delivery
  when it works, but the poller guarantees no messages are missed.
- **SQLite dedup** — `INSERT OR IGNORE` on message ID (`slack-{ts}`)
  means both Socket Mode and API poller can feed the same pipeline
  without duplicates.

### What doesn't work
- Watchdog/reconnect approaches — reconnecting creates zombie
  connections that make the round-robin problem worse
- Ping timeout tuning — extending timeouts delays detection but doesn't
  prevent the underlying socket death
- `app.event('message')` vs `app.message()` — `app.message()` silently
  filters messages with `bot_id`. Use `app.event('message')` if you
  need to receive messages from other apps/bots.

## Thread Handling

Slack threads are a separate event stream from channel messages:

- **Thread replies don't appear in `conversations.history`** — you MUST
  poll `conversations.replies` for each active thread separately
- **Bootstrap active threads on startup** — scan recent channel history
  for messages with `reply_count > 0`, then poll those threads
- **Track active threads** — when the bot replies to a message (creating
  a thread), add it to the active threads set for polling
- **Thread trigger skip** — once the bot is in a thread, all messages in
  that thread should trigger processing (no @mention needed)

## Message Deduplication

- Use the message ID (`slack-{ts}`) as the primary key. Slack timestamps
  are unique per channel.
- `INSERT OR IGNORE` in SQLite handles dedup naturally
- Don't use in-memory sets/caches — they're lost on restart
- Don't rely on Slack's `event_id` — it's not exposed in Socket Mode
  event handlers in bolt-js

## Bot Message Filtering

Slack attaches `bot_id` to messages posted via app tokens (even user
tokens from apps). This causes issues:

- **Don't filter all bot messages** — only filter messages from YOUR
  OWN bot user ID (`msg.user === botUserId`)
- **Triple-check for self-messages**: user_id, bot_id, AND app_id
  (slack-codex-broker pattern)
- **E2E test limitation**: messages from test apps have `bot_id` and
  Socket Mode may not deliver them. API polling solves this.

## Cursor Management

The message cursor tracks what has been PROCESSED, not what has been
RECEIVED:

- Store cursors in SQLite (persists across restarts)
- NEVER advance the cursor past unprocessed messages
- On restart: clear ephemeral state (Claude sessions) but leave cursors
  in place — unprocessed messages get picked up naturally
- Per-thread cursors are separate from channel cursors
- The cursor is the message TIMESTAMP, not a sequential ID

## Recovery After Restart

- Clear ephemeral state (agent sessions, in-memory caches)
- Leave message cursors intact
- Find unprocessed messages per slot (channel + each active thread)
- Enqueue each slot for processing, not just the channel
- Don't "skip" old messages — the user expects a response even if the
  bot restarted between their message and now

## Resource Sizing

- **Memory**: 2Gi minimum, 8Gi recommended. The Claude Agent SDK spawns
  a CLI subprocess that uses 200-300Mi per agent session. With 10
  concurrent agents, that's 2-3Gi just for agents.
- **CPU**: 2-4 cores. Code scaffolding (npm install, tsc) is CPU-heavy.
- **OOMKill at 512Mi** is common during build operations.

## OIDC / Per-User Auth

- Each Slack user needs their own OIDC token (no shared service account)
- Device Authorization Grant (RFC 8628) works well for headless auth
  from Slack — send user a link, they auth in browser, bot gets token
- Store tokens in SQLite with auto-refresh
- Don't pre-create Keycloak users manually — let SSO create them on
  first login (manual creation causes SSO linking conflicts)
- Access token lifetime should be 12+ hours for a bot (5-minute tokens
  cause constant re-auth)
- Disable refresh token rotation (or set high reuse count) — rotation
  invalidates tokens on restart

## Persona / UX for Non-Technical Users

- NEVER mention infrastructure: namespace, pod, node, DAG, container,
  YAML, scaffold, pipeline, cron, gVisor, kubectl, tntc
- Ask questions conversationally (1-2 at a time, not big lists)
- Summarize designs in business terms ("checks the website every 4 hours")
  not technical terms ("cron: 0 */4 * * *, node: fetch-page")
- Ask about collaboration early ("will anyone else use this?")
- Use the bot's own Slack token — never ask users for credentials
- Agent does ALL work — never tell users to run commands

## Keycloak Token Lifetimes for Bots

Access token and SSO session are DIFFERENT lifetimes. A common mistake:

- Access token = 12h (how long the JWT is valid)
- SSO session idle = 12h (how long the refresh token works)
- Result: both expire at the same time → refresh FAILS

Correct config for a bot:
- Access token = 12h (short enough for security)
- SSO session idle = 7 days (refresh token stays valid between access token renewals)
- SSO session max = 30 days (hard limit on total session duration)
- Refresh token rotation = OFF (or high reuse count)

This means: user authenticates once, access token auto-refreshes every 12h,
only need re-auth after 7 days of inactivity.

## Systemic Improvements (CLI, MCP Server, Skill)

### What went wrong with the Rafay workflow build:
1. Generated S3 client code instead of using raw fetch() for rustfs
2. Used useSSL:true for an HTTP internal service
3. Parsed port as number for an S3 client that expected string
4. Didn't run a smoke test after deploy
5. Misattributed its own code bug as a platform issue
6. Spent 20min debugging SPIFFE instead of reporting it
7. Used wrong engine image (missing registry prefix)

### What the CLI could do better:

**`tntc scaffold` should generate correct dependency access code:**
- When a scaffold uses `tentacular-rustfs`, generate the fetch() pattern
  in the node template, not leave it for the agent to figure out
- Include commented examples: "// Access rustfs: see /app/references/exoskeleton-patterns.md"
- Ship a `ctx.rustfs()` helper in the engine that wraps raw fetch with
  the correct URL construction from dependency config

**`tntc deploy` should validate more before deploying:**
- Check that the engine image exists and is pullable
- Check that imagePullSecrets are configured if the image is private
- Check that all contract dependencies are resolvable (exo_status)
- Warn if SPIFFE CSI driver is required but not running

**`tntc test --smoke` post-deploy validation:**
- After deploy, automatically trigger a manual run
- Wait for completion (with timeout)
- Report node-level pass/fail
- If any node fails, show the error and ask if user wants to undeploy

**`tntc configure` should set registry:**
- `tntc configure --registry ghcr.io/randybias` should be part of setup
- The default engine image should use the configured registry
- When running inside The Kraken pod, auto-detect from env vars

### What the MCP server could do better:

**`wf_apply` should validate dependencies at apply time:**
- Before creating the deployment, verify that all contract deps are
  available (rustfs running, postgres accessible, secrets mounted)
- Return errors for unresolvable deps instead of deploying and failing

**`wf_run` should return structured results:**
- Current: just triggers the run
- Better: trigger + poll for completion + return per-node results
- Include stdout/stderr from failed nodes
- Return a structured report: { nodes: [{name, status, error}], overall: pass/fail }

**New tool: `wf_validate`:**
- Pre-deploy validation: check image, deps, secrets, RBAC
- Could be called by `wf_apply` automatically or by the agent before deploy

### What the Skill should include:

**Workflow lifecycle section:**
- Build → Test locally → Deploy → Smoke test → Monitor
- Never skip the smoke test
- How to read node-level errors from wf_logs
- When to report infra issues vs fix code bugs

**Dependency patterns (DONE — references/exoskeleton-patterns.md):**
- rustfs, postgres, Slack, Anthropic code patterns
- Contract declaration examples

**Error classification:**
- Infra errors: image pull, volume mount, driver missing → report to platform team
- Code errors: connection string, port parsing, SSL config → fix the code
- Permission errors: 401/403 → re-auth or request access
- How the agent should distinguish between them
