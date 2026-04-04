## Context

After Phase 2, The Kraken has in-process Agent SDK sessions keyed by group folder. All messages in a Slack channel go to the same session regardless of thread. Slack's threading model means users expect that a reply in a thread continues that specific conversation, not the channel-wide one.

The Slack API provides `thread_ts` on every message that belongs to a thread. Messages posted at the channel level have no `thread_ts`. The bot must track this and route to the correct agent session.

## Goals / Non-Goals

**Goals:**
- Map each Slack thread to an independent Agent SDK session
- Persist thread-to-session mapping in SQLite so sessions survive restarts (if SDK supports resume)
- Reply within the originating thread (not at channel level)
- Garbage-collect idle thread sessions to bound memory
- Channel-level messages (no thread) continue to use the group-level session

**Non-Goals:**
- Cross-thread context sharing (each thread is fully isolated)
- Thread summarization or handoff between threads
- Retroactive threading (messages sent before thread support are not re-threaded)

## Decisions

### 1. Session key: string concatenation with channel_id

**Choice:** Session key is `channel_id` for channel-level messages, `channel_id:thread_ts` for threaded messages.

**Rationale:** String concatenation is simpler than a tuple key. Using `channel_id` alone (not a sentinel) for channel-level messages is cleaner. The colon separator is safe because neither channel_id nor thread_ts contain colons.

### 2. Sessions table with composite PK and resume support

**Choice:** Existing `sessions` table gets composite PK `(group_folder, thread_ts)` plus `resume_at` and `last_active` columns. No separate `thread_sessions` table needed.

**Rationale:** Extending the existing sessions table is simpler than adding a new table. The `resume_at` column supports SDK session resume. The `last_active` column supports idle GC — stale thread sessions auto-pruned after 7 days.

### 3. Reply-in-thread via thread_ts parameter

**Choice:** Pass `thread_ts` to `chat.postMessage` for threaded replies. Omit for channel-level messages.

**Rationale:** Slack's API uses `thread_ts` to route replies into threads. This is the standard approach.

### 4. Per-thread concurrency in GroupQueue

**Choice:** GroupQueue concurrency key changes from `chatJid` to `chatJid:threadTs`. Different threads in the same channel run independent agents concurrently.

**Rationale:** Threads are independent conversations. Serializing them behind the same channel would add unnecessary latency. Per-thread concurrency matches user expectations — each thread responds independently.

## Risks / Trade-offs

**[Risk] Many concurrent threads exhaust memory** -> Mitigation: Stale thread sessions auto-pruned after 7 days. SESSION_IDLE_TIMEOUT from Phase 2 also applies per-thread.

**[Risk] Thread_ts not always present in Slack events** -> Mitigation: Treat missing thread_ts as channel-level message (use channel_id alone as session key). Bolt's message event always includes thread_ts when the message is in a thread.

**[Risk] Session resume may not work across restarts** -> Mitigation: Accept fresh session on restart for now. Persist thread_ts mapping anyway for future use.
