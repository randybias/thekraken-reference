## 1. Types and schema

- [ ] 1.1 Add `thread_ts?: string` to `NewMessage` interface in `src/types.ts`
- [ ] 1.2 Migrate `sessions` table to composite PK `(group_folder, thread_ts)` with `resume_at TEXT` and `last_active TEXT` columns
- [ ] 1.3 Add `thread_ts TEXT` column to `messages` table (ALTER TABLE migration with NULL default) plus index
- [ ] 1.4 Add db functions: `getThreadSession(groupFolder, threadTs)`, `setThreadSession(groupFolder, threadTs, sessionId)`, `deleteStaleThreadSessions(staleDays)`, `updateSessionLastActive(groupFolder, threadTs)`

## 2. Slack channel updates

- [ ] 2.1 Update `src/channels/slack.ts` message handler: extract `thread_ts` from Slack event and include in NewMessage
- [ ] 2.2 Update `sendMessage` signature to accept optional `thread_ts` parameter
- [ ] 2.3 Pass `thread_ts` to `chat.postMessage` when present for threaded replies

## 3. Agent manager thread keying

- [ ] 3.1 Update agent-manager session key: `channel_id` for channel-level, `channel_id:thread_ts` for threaded
- [ ] 3.2 Update `query()` signature to accept optional `thread_ts` parameter
- [ ] 3.3 Implement per-thread session creation and lookup using string key

## 4. GroupQueue concurrency

- [ ] 4.1 Update GroupQueue concurrency key from `chatJid` to `chatJid:threadTs` so threads run independently
- [ ] 4.2 Implement 7-day stale session pruning (periodic scan of `last_active` column)

## 5. Orchestrator integration

- [ ] 5.1 Update `src/index.ts` message processing: pass `thread_ts` from NewMessage to `agentManager.query()`
- [ ] 5.2 Update Slack reply calls: pass `thread_ts` to `sendMessage()` for threaded replies
- [ ] 5.3 Update `storeMessage()` calls to include `thread_ts`

## 6. Verification

- [ ] 6.1 Run `npm run build` — zero compilation errors
- [ ] 6.2 Run `npm run typecheck` — zero type errors
- [ ] 6.3 Verify sessions table has new composite PK on startup
- [ ] 6.4 Run `npm run lint` and fix issues
