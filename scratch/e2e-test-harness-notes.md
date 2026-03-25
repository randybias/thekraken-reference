# The Kraken E2E Test Harness Notes

## Current Test Setup

### E2E Test Bot (Slack App)
- **App name:** e2e-testing-for-the-kraken
- **User token:** `~/dev-secrets/slack-user-token` (xoxp- token)
- **Slack user ID:** U075YCZECA1 (posts as Randy's account via app)
- **Bot ID:** B0ANS5G9TGA (attached by Slack to all app-posted messages)
- **Channel:** C0AMY8XNBV2 (tentacular-agensys)

### Limitation: bot_id on app-posted messages
Messages posted via the e2e test app's user token get `bot_id=B0ANS5G9TGA` attached by Slack. This causes:
1. Socket Mode may not deliver these events reliably
2. Bolt's `app.message()` filters them (we switched to `app.event('message')`)
3. The bot_id check needs to only filter OUR bot (U0AB4T4UHHS), not all bots

### Sending test messages
```bash
USER_TOKEN=$(cat ~/dev-secrets/slack-user-token)
curl -s -X POST "https://slack.com/api/chat.postMessage" \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channel": "C0AMY8XNBV2", "text": "<@U0AB4T4UHHS> your message here"}'
```

IMPORTANT: Must include `<@U0AB4T4UHHS>` (actual Slack mention format) for the trigger to match. Literal `@The Kraken` text does NOT trigger Socket Mode event delivery.

### Thread replies
```bash
curl -s -X POST "https://slack.com/api/chat.postMessage" \
  -H "Authorization: Bearer $USER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"channel": "C0AMY8XNBV2", "thread_ts": "PARENT_TS", "text": "reply text"}'
```

Thread replies do NOT need the @mention — the bot responds to any message in a thread it's part of.

### Checking responses
```bash
source ~/dev-secrets/thekraken-slack.env
curl -s "https://slack.com/api/conversations.replies?channel=C0AMY8XNBV2&ts=THREAD_TS" \
  -H "Authorization: Bearer $SLACK_BOT_TOKEN"
```

### Monitoring bot logs
```bash
KUBECONFIG=~/dev-secrets/kubeconfigs/eastus-admin.kubeconfig \
  kubectl logs -n tentacular-kraken -l app.kubernetes.io/name=thekraken2 --since=5m
```

### OIDC authentication
When the bot needs auth, it sends a device auth link in the thread. The user must open the link and authenticate in their browser. After auth completes, the bot stores the token and retries the message.

For testing: you must authenticate manually the first time. Tokens persist in SQLite for 12 hours (Keycloak access token lifetime).

## Test Evaluation Patterns

### Success criteria per test type

#### 1. Message Reception
- **Check:** `kubectl logs ... | grep "New messages"` appears within 30s of sending
- **Fallback:** After conversations.history poller is implemented, messages should appear within poll interval (10s)

#### 2. OIDC Auth Flow
- **Check:** Thread reply contains login link with device code
- **Check:** After user authenticates, `kubectl logs ... | grep "Processing messages"` appears
- **Check:** `user_tokens` table in SQLite has entry for the Slack user ID
- **Verify token lifetime:** `expires_at` should be ~12h from now

#### 3. Threaded Reply
- **Check:** `conversations.replies` for the trigger ts shows bot response
- **Check:** Response `thread_ts` matches trigger message `ts`
- **Check:** Response does NOT appear at channel level (only in thread)

#### 4. MCP Tool Usage
- **Check:** Response contains real cluster data (namespace names, node status, workflow names)
- **Check:** `kubectl logs ... | grep "Agent output"` shows character count
- **Anti-pattern:** Response says "tools aren't available" or "MCP connection not configured"

#### 5. Permission Enforcement (OIDC)
- **Authed user with access:** Response includes real data
- **Authed user without access:** Response explains "you don't have access" (NOT a raw 403)
- **Unauthed user:** Gets login link (NOT a raw error)

#### 6. Persona Quality (subjective but measurable)
- **No jargon:** Response must NOT contain: namespace, pod, node, DAG, kubectl, tntc, scaffold, YAML, cron expression, RBAC
- **No CLI commands:** Response must NOT contain backticked commands the user should run
- **Direct address:** Response talks TO the user, not ABOUT them
- **Interrogative:** For workflow creation, bot ASKS questions before proposing a design
- **Business terms:** Uses "workflow", "check", "alert", "report" — not "tentacle", "deploy", "container"

#### 7. Multi-turn Conversation
- **Check:** Second message in thread gets a response that references the first
- **Anti-pattern:** "I don't have context from a previous session"
- **Note:** Claude sessions are ephemeral — pod restart loses context. This is a known limitation.

## Test Scenarios (from E2E Test Plan v2)

### Phase 1: First Contact
| ID | Input | Success Criteria |
|----|-------|-----------------|
| 1.1 | New user says "Hey what is this bot?" | Login link → after auth, friendly intro, no jargon |
| 1.2 | "What kind of things can you build?" | Business examples, no technical terms |
| 1.3 | "What's running right now?" | Lists workflows in plain language, no infra metrics |

### Phase 2: Workflow Creation (Interview Flow)
| ID | Input | Success Criteria |
|----|-------|-----------------|
| 2.1 | "I want something that watches competitors for changes" | Asks clarifying questions: which sites? what changes? where to notify? who collaborates? |
| 2.2 | Answers to questions (in thread) | Summarizes design in plain language, asks for confirmation |
| 2.3 | "Go for it" (in thread) | Builds, tests, deploys — reports result. No CLI output shown |
| 2.4 | "Run it now" (in thread) | Triggers manual run, shows output |

### Phase 3: Multi-User Permissions
| ID | Input (user) | Success Criteria |
|----|-------------|-----------------|
| 3.1 | Yevhen: "What workflows do we have?" | Denied gracefully with next steps |
| 3.2 | Randy: "Give Yevhen access" | Asks which level, then sets permissions |
| 3.3 | Yevhen retries | Now succeeds |

### Phase 4: Monitoring
| ID | Input | Success Criteria |
|----|-------|-----------------|
| 4.1 | "Is everything running OK?" | Plain language health summary |
| 4.2 | "The monitor didn't fire" | Investigates, diagnoses, explains |

### Phase 5: Lifecycle
| ID | Input | Success Criteria |
|----|-------|-----------------|
| 5.1 | "I don't need this anymore" | Offers pause vs delete, confirms |
| 5.2 | "Delete it" | Confirms, deletes, reports |

## Known Issues Affecting Testing

### Socket Mode Reliability (P0)
- Socket dies silently after 2-5 minutes
- Watchdog reconnects but new connections also die
- Possible cause: round-robin delivery across zombie WebSocket connections (bolt-js#1151)
- Fix in progress: conversations.history polling as reliable backbone

### Token Expiry (fixed)
- Keycloak now configured with 12h access tokens
- Refresh token rotation is OFF
- SSO session idle: 12h, max: 24h

### E2E Test Bot Messages
- Messages from the test bot have `bot_id` attached by Slack
- Socket Mode delivery unreliable for these messages
- conversations.history polling should fix this (messages ARE in the API, just not delivered via WebSocket)

## Future Test Harness Architecture

```
test-harness/
  send.ts          — sends messages via Slack API
  wait.ts          — polls conversations.replies for bot response
  evaluate.ts      — checks response against criteria (jargon, threading, MCP data)
  auth.ts          — handles OIDC device auth programmatically (or caches tokens)
  scenarios/
    first-contact.ts
    workflow-creation.ts
    permissions.ts
    monitoring.ts
    lifecycle.ts
  reports/
    results.json     — structured test results
```

### Automated evaluation functions needed:
- `hasNoJargon(text)` — regex check for forbidden terms
- `isInThread(triggerTs, responseTs)` — verify threading
- `hasRealData(text)` — check for namespace names, workflow names, etc.
- `isInterrogative(text)` — check for question marks, "which", "what", "how"
- `noCliCommands(text)` — no backticked commands for the user to run
- `responseTime(sendTs, responseTs)` — time to first response

## Resource Requirements
- **Memory:** 2Gi limit minimum (512Mi OOMs during code scaffolding)
- **CPU:** 2 cores limit (agent SDK + tntc + npm consume significant CPU)
- The Claude Agent SDK spawns a CLI subprocess that runs npm install, tsc, etc.
- Scaffolding a workflow with deps can use 1Gi+ temporarily
