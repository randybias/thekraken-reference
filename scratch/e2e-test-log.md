# E2E Test Log — The Kraken v2

## Blocking Issues (must fix before next test round)

### Issue #9: Socket Mode silently dies — NO RECONNECT (P0)
- Socket Mode WebSocket appears connected but stops delivering events
- Happens consistently after 5-15 minutes or after one agent interaction
- No disconnect/reconnect events logged — Bolt thinks it's still connected
- The extended ping timeouts (30s/60s) aren't helping
- Known Slack Bolt issue (GitHub: bolt-js#1151, #2113, #2496, node-slack-sdk#1652)
- **Fix options:**
  1. Active watchdog: timer that checks if any events received in last N minutes, forces reconnect if not
  2. API polling fallback: if Socket Mode is silent for 60s, poll conversations.history as backup
  3. Consider HTTP Events API instead of Socket Mode (requires public ingress but more reliable)
- **Impact:** CRITICAL — can't complete multi-turn conversations

### Issue #11: Socket Mode events delayed on startup
- After pod start, events take 2-6 minutes to arrive even though connection appears established
- May be Slack-side buffering or WebSocket handshake timing
- **Impact:** HIGH — users think bot is down right after restart

## High Issues (fix before production)

### Issue #1: OIDC tokens don't survive Keycloak session expiry
- 5-minute access token lifetime + Keycloak refresh token rotation
- After pod restart, old refresh token is invalidated → user must re-auth
- Need: longer Keycloak token lifetime, or disable refresh rotation, or handle gracefully
- **Impact:** HIGH — re-auth on every restart

### Issue #7: Email claim missing from access token
- Keycloak not mapping email to access token (only ID token)
- MCP server uses email for ownership matching → permissions fail without it
- Need: Keycloak admin enables "Add to access token" on email mapper
- **Impact:** HIGH — ownership/permissions broken

### Issue #8: Groups architecture — needs design discussion
- How do Slack channels map to Keycloak groups to tentacular permission groups?
- Current model: each Slack user authenticates independently, permissions are per-user
- Question: should a Slack channel map to a permission group automatically?
- **Impact:** UNKNOWN — architectural

## Medium Issues (fix for good UX)

### Issue #3: Infra details in responses
- Reports CPU cores, memory, pod counts to non-technical users
- Skill should instruct: report in business terms only
- Example: "Everything's running smoothly" instead of "~2.9 cores free (of 4 total)"

### Issue #6: Session lost on pod restart
- Claude agent sessions are ephemeral — context lost on restart
- Kraken asks "can you remind me what we were working on?"
- Need: conversation summary persistence or session archival

### Issue #10: Mentions "namespace" and "DAG" to non-technical users
- "What namespace should this live in?"
- "I'll sketch the DAG for your OK"
- Persona needs stronger: NEVER use these terms with users

### Issue #12: Doesn't ask about collaboration
- Test plan expects: "Will anyone else be working on this?"
- Kraken skips this → misses the multi-user permission setup opportunity

## Fixed Issues

### Issue #4: Webhook misuse — FIXED
- Kraken asked for Slack creds → now uses its own bot token
- Fixed in persona CLAUDE.md

### Issue #5: Thread trigger requires mention — FIXED
- Thread replies now auto-trigger without @mention
- Fixed in index.ts

## Test Results

| # | Test | Result | Notes |
|---|------|--------|-------|
| 1.3 | What's running (Randy) | PASS | Too much infra detail (Issue #3) |
| 2.1 | Workflow creation interview | PARTIAL | Good questions but mentions namespace/DAG (Issue #10), doesn't ask about collab (#12) |
| 2.2 | Follow-up in thread | BLOCKED | Socket died between turns (Issue #9) |
| 2.3 | Build confirmation | NOT TESTED | Blocked by #9 |
| 2.4 | Manual run | NOT TESTED | Blocked by #9 |
| 3.x | Multi-user permissions | NOT TESTED | Blocked by #9, also needs #7 fixed |
| 4.x | Monitoring/troubleshooting | NOT TESTED | |
| 5.x | Lifecycle management | NOT TESTED | |
| 6.x | Edge cases | NOT TESTED | |

## What Works Well
- OIDC device auth flow — login link sent, user auths in browser, token stored
- Per-user identity — MCP calls carry user's OIDC token
- Threaded replies — each conversation in its own thread
- Thread continuity — no @mention needed for follow-ups
- MCP tools — real cluster data (namespace list, health checks)
- Agent-first persona — doesn't tell users to run commands
- Interrogative design — asks questions before building
- Auto-registration — channels registered automatically
- Graceful permission denial — tells user they need access

## Session 2 Results (API Poller)

### Fixed Issues
- **#9 Socket Mode reliability**: FIXED — API poller as reliable backbone, Socket Mode optional
- **#1 Token expiry**: FIXED — Keycloak configured with 12h access tokens
- **#11 Events delayed on startup**: FIXED — API poller doesn't depend on Socket Mode events

### New Test Results

| # | Test | Result | Notes |
|---|------|--------|-------|
| API-1 | Message via e2e test bot | PASS | Poller found message within 10s |
| API-2 | OIDC auth with 12h tokens | PASS | Token survived, no re-auth needed |
| 1.3r | What's running (retry) | PASS | "No workflows deployed" — correct |
| 2.1r | Competitor watch interview | PASS | Asked good clarifying questions |
| 2.2r | Follow-up with details | PASS | Retained full thread context |
| 2.3r | Build confirmation | PASS | Proposed 4-node DAG, waiting for OK |
| Keycloak | Yevhen SSO issue | FIXED | Deleted manual account, SSO will create properly |

### Remaining Persona Issues
- Still mentions "namespace" and "DAG" to non-technical users
- Doesn't ask about collaboration (who else will work on this?)
- Shows technical node names (fetch-page, compare-snapshot)

### Architecture Validated
- API poller (10s) + Socket Mode (optional) = reliable message reception
- SQLite dedup via INSERT OR IGNORE on message ID
- Thread polling via conversations.replies for active threads
- Bootstrap active threads from recent channel history on startup
- Recovery: clear Claude sessions, leave message cursors intact

### Issue #13: OOMKilled during code scaffolding
- Pod OOMKilled at 512Mi when Claude Agent SDK scaffolds code (npm install + code gen)
- Bumped to 2Gi limit, 512Mi request
- Impact: HIGH — kills the pod mid-conversation during build operations

### Issue #14: Build operations take 15+ minutes and may not complete
- Agent processing started, 1 Claude process active, but no output after 17 min
- 303Mi memory, no OOM — the agent is just slow
- May be hitting Anthropic API rate limits during multi-step code generation
- Or stuck in a tntc scaffold → npm install → test loop
- Need: progress reporting via send_message IPC during long builds
- Need: investigate if tntc scaffold works properly inside the pod
- Impact: HIGH — can't complete the workflow creation test

### Session 2 Final Status
- API poller: WORKING — reliable message reception
- OIDC: WORKING — 12h tokens, no re-auth needed
- Persona: WORKING — jargon-free responses verified
- Threading: FIXED — per-thread slot recovery
- Build: BLOCKED — agent doesn't complete multi-step builds

### Issue #14 RESOLVED: Build DID complete but agent got stuck on infra issues
- The Kraken SUCCESSFULLY scaffolded and deployed the rafay-competitor-monitor
- Built: full site crawler (150 pages), snapshot diffing, Claude analysis, Slack alerts
- Deployment failed due to two infra issues:
  1. Engine image was ghcr.io/tentacular/engine:latest (wrong) — should be ghcr.io/randybias/tentacular-engine:latest
  2. No imagePullSecrets on the deployment
  3. SPIFFE CSI driver not running on node
- The Kraken spent 20+ minutes trying to work around these instead of reporting them
- After manual fix (correct image + pull secret), workflow is RUNNING

### Issue #15: tntc default engine image is wrong
- tntc defaults to "tentacular-engine:latest" (no registry) which resolves differently
- Need: tntc configure should set the registry to ghcr.io/randybias
- Or: the Kraken's tntc config should include registry

### Issue #16: Kraken should NOT work around infra issues
- Spent 20 min debugging SPIFFE and image pull instead of reporting them
- Persona needs: "If deployment fails with infra errors (image pull, volume mount, 
  missing drivers), report the specific error and what the platform team needs to fix.
  Do NOT try to work around infrastructure issues."

### Issue #17: Kraken did not send intermediate progress updates
- 20 min of work with no Slack messages to the user
- Should use send_message IPC for progress: "Scaffolding...", "Testing...", 
  "Deploying...", "Hit an issue: [description]"

### Issue #18: SSO session idle timeout too short for refresh tokens
- Access token (12h) expires, refresh fails because SSO session (12h) also expired
- Fixed: SSO session idle = 7 days, max = 30 days, offline = 30 days
- Now: access token refreshes every 12h, refresh token valid for 7 days of inactivity
- Users authenticate once per week at most

### Keycloak Config (final)
| Setting | Value |
|---------|-------|
| Client access token lifetime | 12 hours |
| Realm SSO session idle | 7 days |
| Realm SSO session max | 30 days |
| Offline session idle | 30 days |
| Refresh token rotation | OFF |
| Email in access token | YES |

## Session 3 Results

### Test Results

| # | Test | Result | Notes |
|---|------|--------|-------|
| 1.3 | What's running | PASS | "1 workflow: Rafay competitor monitor" — no jargon |
| 2.4 | Run workflow | PASS | Triggered, reported success/failure clearly, infra issue reported not worked around |
| Auth | Re-auth after Keycloak fix | PASS | 7-day session working, refresh token valid |

### Keycloak Session Fix Deployed
- SSO session idle: 7 days (was 12h)
- SSO session max: 30 days (was 24h)
- GitHub issue filed: randybias/tentacular-mcp#84

### Persona Improvements Verified
- No jargon in "what's running" response
- Infra issues reported clearly, NOT worked around
- Offered actionable next steps

### Infrastructure Issues Found
- Engine image: default `tentacular-engine:latest` needs registry prefix (tntc config)
- Snapshot storage: rustfs port 9000 misconfigured
- SPIFFE CSI driver not running on node
- All correctly reported by The Kraken (after persona fix)

### Issue #19: Kraken misattributed its own code bug as a platform issue
- "Invalid port : 9000" is a malformed port parameter in the generated workflow code
  (space before colon), NOT a platform/rustfs config issue
- rustfs IS running and listening on port 9000 in tentacular-exoskeleton
- The Kraken should have recognized this as a bug in its own code and offered to fix it
- Persona needs: distinguish between infra issues (image pull, driver missing) and
  code bugs (connection string malformed, wrong URL, bad config in generated code)

### Issue #19 Root Cause: Skill gap — wrong pattern for exoskeleton deps
- The Kraken imported an S3 client library and used useSSL:true + numeric port
- The CORRECT pattern uses raw fetch() with the URL from ctx.dependency()
- Pattern: `${scheme}://${rustfs.host}:${rustfs.port}/${key}` with PUT/GET/DELETE
- Reference: tentacular-scaffolds/quickstarts/e2e-exoskeleton-test/nodes/test-rustfs.ts
- **The skill needs code patterns for using exoskeleton dependencies**
- Without these patterns, the Kraken reinvents the wheel incorrectly every time

### Issue #20: Skill needs exoskeleton dependency code patterns
- How to use ctx.dependency() properly
- How to connect to rustfs (raw fetch, not S3 client)
- How to connect to postgres (connection string from dependency)
- How to use anthropic API via dependency
- How to post to Slack via dependency
- These should be in references/exoskeleton-patterns.md or similar

### Issue #21: Need workflow validation before reporting success
- The Kraken should verify the workflow works BEFORE telling the user it's done
- Run a smoke test (manual trigger) after deploy
- Check that all nodes succeed
- Report specific failures if the smoke test fails
- Don't say "it's deployed" until it's tested

### Issue #22: SPIFFE CSI driver never deployed on eastus1
- SPIRE agent running but CSI driver (`csi.spiffe.io`) not installed
- MCP server has TENTACULAR_EXOSKELETON_SPIRE_ENABLED=true
- MCP injects spiffe-workload-api volume on wf_apply
- Pod fails with "driver name csi.spiffe.io not found"
- Fixed: disabled SPIRE on MCP server (TENTACULAR_EXOSKELETON_SPIRE_ENABLED=false)
- Proper fix: deploy the spiffe-csi-driver DaemonSet, or have MCP check CSI driver
  registration before injecting the volume

### Issue #23: No maxTurns on Claude Agent SDK query()
- Agent can run indefinitely (30+ min) in tool-use loops
- No timeout configured — AGENT_TIMEOUT in config.ts was never wired in
- Fixed: added maxTurns: 200 to query() options
- 200 turns should be enough for any build task, prevents infinite loops

### Issue #24: Agent creates duplicate deployments
- When redeploy fails, agent creates a second deployment with a different name
- competitor-intel-monitor alongside rafay-competitor-monitor
- Need: check for existing deployments before creating new ones
- Or: use wf_apply consistently (it should handle updates)

### Session 3 Build Attempts Summary
- Build 1: Succeeded, hit SPIFFE + image pull issues, agent spent 20min debugging
- Build 2: Timed out after 30min — agent stuck debugging node path resolution
- Build 3: Same — timed out in debugging loop
- Root causes: SPIFFE CSI driver missing, wrong engine image, no maxTurns
- Fixes applied: disabled SPIFFE, correct registry, maxTurns: 200

## Session 4: Build + Smoke Test SUCCESS

### Test 2.3+2.4: Build and verify workflow — PASS
- Built fresh rafay-competitor-monitor with correct rustfs patterns
- Used /app/references/exoskeleton-patterns.md as instructed
- Deployed to tent-dev without SPIFFE issues (disabled)
- Smoke test: all 3 nodes passed (fetch, snapshot, analyze)
- Fetched 126KB from rafay.co, stored baseline in rustfs
- Correctly skipped analysis on first run (no prior snapshot)
- Response: NO JARGON, plain language, clear result
- Time: 9 minutes (scaffold + deploy + smoke test)
- maxTurns: 200 prevented infinite loops

### What Made It Work
1. Exoskeleton patterns reference (/app/references/exoskeleton-patterns.md) — correct rustfs usage
2. SPIFFE disabled on MCP server — no volume mount failures
3. maxTurns: 200 — agent doesn't get stuck
4. Jargon-free persona — clean user-facing output
5. 8Gi memory — no OOM during build

### Multi-User Tests (3.x) — BLOCKED on Yevhen authentication
- Yevhen needs to message @The Kraken and complete device auth
- After auth: test namespace permission denial
- Test: Randy grants Yevhen access, then Yevhen retries
- Cannot be automated without Yevhen's participation

### Remaining Test Plan
| # | Test | Status | Blocker |
|---|------|--------|---------|
| 3.1 | Yevhen denied access | PENDING | Needs Yevhen to authenticate |
| 3.2 | Randy grants access | PENDING | After 3.1 |
| 3.3 | Yevhen retries successfully | PENDING | After 3.2 |
| 4.1 | Health check | PASS (tested earlier) | |
| 4.2 | Troubleshooting | PARTIAL — rustfs bug reported but misattributed | |
| 5.1 | Pause/delete workflow | NOT TESTED | |
| 6.1 | Vague request handling | NOT TESTED | |
| 6.2 | Out-of-scope request | NOT TESTED | |

### Issue Summary (all sessions)
| # | Issue | Severity | Status |
|---|-------|----------|--------|
| 1 | Token expiry on restart | HIGH | FIXED (7-day SSO session) |
| 3 | Infra details in responses | MEDIUM | FIXED (jargon-free persona) |
| 7 | Email claim missing | HIGH | FIXED (was already configured) |
| 9 | Socket Mode unreliable | CRITICAL | FIXED (API poller backbone) |
| 10 | Mentions namespace/DAG | MEDIUM | FIXED (persona rewrite) |
| 13 | OOMKilled at 512Mi | HIGH | FIXED (8Gi limit) |
| 15 | Wrong engine image default | HIGH | tntc config needs registry |
| 16 | Works around infra issues | MEDIUM | FIXED (persona: report, don't fix) |
| 17 | No progress updates | MEDIUM | FIXED (persona: send_message during builds) |
| 19 | Misattributed code bug | MEDIUM | PARTIALLY FIXED (exo patterns help) |
| 20 | Skill needs exo patterns | HIGH | FIXED (references/exoskeleton-patterns.md) |
| 21 | No smoke test after deploy | HIGH | FIXED (persona: always smoke test) |
| 22 | SPIFFE CSI not deployed | HIGH | WORKAROUND (disabled SPIFFE) |
| 23 | No maxTurns limit | HIGH | FIXED (maxTurns: 200) |
| 24 | Duplicate deployments | MEDIUM | NOT FIXED (need wf_apply logic) |
| 25 | Workspace in /tmp/ lost on restart | MEDIUM | NOT FIXED (needs PVC workspace) |

### Additional Tests (Session 4 continued)

| # | Test | Result | Notes |
|---|------|--------|-------|
| 6.1 | Vague request ("build me a workflow") | PASS | "What do you want it to do?" — no guessing |
| 6.2 | Out of scope ("weather in Denver") | PASS | Polite redirect, matches persona exactly |
| 5.1 | Delete request | PASS | Confirms before deleting, explains what's lost |
| 5.1b | Cancel deletion | PASS | Didn't delete without confirmation |

### Full Test Results Summary

**PASSING (16 tests):**
- 1.3: What's running
- 2.1: Interview flow (asks good questions)
- 2.2: Follow-up with details (retains context)  
- 2.3: Design confirmation (plain language)
- 2.4: Build + deploy + smoke test (end-to-end!)
- 4.1: Health check (real cluster data)
- 5.1: Delete confirmation
- 5.1b: Cancel deletion
- 6.1: Vague request handling
- 6.2: Out-of-scope redirect
- Auth: OIDC device auth flow
- Auth: 12h token + 7-day refresh
- API poller: reliable message reception
- Threading: multi-turn context
- Persona: jargon-free responses
- Persona: agent-first (does work, doesn't tell user to)

**BLOCKED (3 tests):**
- 3.1-3.3: Multi-user permissions (needs Yevhen)

**NOT TESTED (2 tests):**
- 4.2: Troubleshooting (partially tested via rustfs bug)
- 6.4: Concurrent threads

## Hotfix Status

| # | Issue | Fix | Status |
|---|-------|-----|--------|
| 15 | tntc registry default | entrypoint.sh + TNTC_REGISTRY env | DEPLOYED |
| 22 | SPIFFE CSI driver | Helm upgrade blocked by field conflict | WORKAROUND (disabled) |
| 24 | Duplicate deployments | Persona: check wf_list, use wf_apply | DEPLOYED |
| 25 | Workspace in /tmp | entrypoint.sh creates /app/data/workspaces/ | DEPLOYED |
| 84 | Keycloak SSO timeout | Issue filed, Yevhen will fix | TRACKED |

## Start/Stop Hooks

### Start Hook (build acknowledgement) — WORKING
- Detects build/create/deploy requests on new conversations
- Sends "On it!" acknowledgement within seconds
- Does NOT fire for thread follow-ups with existing sessions
- Regex: /\b(build|create|set up|make|deploy|scaffold)\b/i

### Stop Hook (jargon filter) — WORKING
- Replaces common jargon in agent output before sending to Slack:
  - namespace → workspace
  - DAG → workflow
  - cron expression → schedule
  - gVisor → secure sandbox
  - rustfs → storage
  - kubectl/tntc commands → (system command)
- Catches jargon that leaks through despite persona instructions

## Session 5 Observations

### Thread handling — mostly working
- Start hook fires correctly on build requests
- Jargon filter catches most terms
- Multi-turn conversations work in threads
- API poller + 16h pod uptime = stable

### Issue #26: Stop hook doesn't filter "pod" and "container"
- "pod" regex was left as passthrough to avoid false positives in URLs
- "container" not in the filter list at all
- Kraken said "The uptime pod is stuck" and "container image"
- Fix: add pod/container to filter with word-boundary matching

### Issue #27: Agent invents wrong engine image name
- Agent used ghcr.io/tentacular-sh/runtime:latest (doesn't exist)
- Should use ghcr.io/randybias/tentacular-engine:latest
- tntc config has registry=ghcr.io/randybias but agent bypassed tntc
  and generated the deployment YAML directly
- Need: persona instruction to ALWAYS use tntc deploy, never hand-craft deployments
- Or: add engine image to tntc config and have skill reference it

### Issue #28: Agent intro appeared mid-thread
- "I'm The Kraken" intro message appeared inside a build thread
- Agent used send_message IPC which went to the same thread
- The intro should only appear on first-ever interaction, not mid-conversation
