## ADDED Requirements

### Requirement: Sessions table supports composite thread key
The existing `sessions` table SHALL be migrated to a composite primary key `(group_folder, thread_ts)` with additional columns `resume_at TEXT` and `last_active TEXT`. For channel-level sessions (no thread), `thread_ts` SHALL be an empty string.

#### Scenario: New thread creates session mapping
- **WHEN** a message arrives with a thread_ts that has no existing session
- **THEN** the system SHALL insert a new row with composite key `(group_folder, thread_ts)`, a fresh session_id, and current timestamp as last_active

#### Scenario: Existing thread updates last_active
- **WHEN** a message arrives with a thread_ts that has an existing session mapping
- **THEN** the system SHALL update the `last_active` timestamp to the current time

### Requirement: Messages table tracks thread_ts
The messages table SHALL include a `thread_ts TEXT` column (nullable) with an index. Messages within a thread SHALL store the thread_ts. Channel-level messages SHALL have NULL thread_ts.

#### Scenario: Threaded message stored with thread_ts
- **WHEN** a message with thread_ts is stored
- **THEN** the messages row SHALL have the thread_ts column populated

#### Scenario: Channel-level message stored without thread_ts
- **WHEN** a message without thread_ts is stored
- **THEN** the messages row SHALL have NULL in the thread_ts column

### Requirement: Stale thread sessions are garbage collected
The system SHALL periodically prune thread sessions where `last_active` is older than 7 days. The corresponding agent-manager session SHALL also be destroyed.

#### Scenario: Thread session exceeds 7-day staleness threshold
- **WHEN** a session row has `last_active` older than 7 days
- **THEN** the system SHALL delete the row from sessions and destroy the agent-manager session

### Requirement: GroupQueue uses per-thread concurrency key
The GroupQueue concurrency key SHALL change from `chatJid` to `chatJid:threadTs`. Different threads in the same channel SHALL be processed concurrently.

#### Scenario: Two threads in same channel process concurrently
- **WHEN** messages arrive in two different threads of the same channel simultaneously
- **THEN** GroupQueue SHALL process both concurrently (different concurrency keys)

#### Scenario: Same thread serializes messages
- **WHEN** two messages arrive in the same thread
- **THEN** GroupQueue SHALL process them serially (same concurrency key)
