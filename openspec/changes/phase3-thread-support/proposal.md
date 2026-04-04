## Why

Slack conversations happen in threads. Without thread awareness, The Kraken treats every message in a channel as part of one flat conversation — losing context, mixing unrelated discussions, and making multi-turn interactions impossible. Thread support maps each Slack `thread_ts` to an isolated Agent SDK session, so users get independent conversations within a single channel.

## What Changes

- **Update `src/channels/slack.ts`**: Extract `thread_ts` from inbound messages and pass it through the message pipeline. Reply to messages within their originating thread (use `thread_ts` in `chat.postMessage`).
- **Update `src/agent-manager.ts`**: Key sessions by `(group, thread_ts)` instead of just `group`. Create new SDK sessions per thread, resume existing sessions when a thread continues. Garbage-collect idle thread sessions after configurable timeout.
- **Update `src/db.ts` schema**: Add `thread_sessions` table mapping `(chat_jid, thread_ts)` to `session_id`. Add `thread_ts` column to `messages` table for thread-aware message history.
- **Update `src/types.ts`**: Add `thread_ts?: string` to `NewMessage` interface.
- **Update `src/index.ts`**: Pass `thread_ts` through the message processing pipeline to agent-manager.

## Capabilities

### New Capabilities
- `thread-context`: Per-thread conversation isolation — each Slack thread gets its own Agent SDK session with independent context. Includes session creation, resumption, idle garbage collection, and thread-aware message history queries.

### Modified Capabilities
- `slack-channel`: Add thread_ts extraction from inbound messages, thread-aware reply routing
- `agent-manager`: Key sessions by (group, thread_ts) tuple instead of group alone

## Impact

- **Database**: New `thread_sessions` table, new column on `messages`. Migration must be backwards-compatible (ALTER TABLE with defaults).
- **Code**: Touches slack.ts, agent-manager.ts, db.ts, types.ts, index.ts — roughly 5 files modified
- **Memory**: More concurrent sessions in memory (one per active thread vs one per group). Need configurable session limit and GC policy.
- **User experience**: Multi-turn conversations work naturally in threads. Channel-level messages (no thread) still work as before (use channel-level session).
