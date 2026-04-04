## MODIFIED Requirements

### Requirement: Agent manager keys sessions by channel and thread
The agent-manager SHALL key sessions by `channel_id` for channel-level messages and `channel_id:thread_ts` for threaded messages. Each unique key SHALL map to an independent Agent SDK session.

#### Scenario: Two threads in the same channel use different sessions
- **WHEN** messages arrive in the same channel but with different thread_ts values
- **THEN** agent-manager SHALL create and maintain separate Agent SDK sessions for each thread

#### Scenario: Channel-level messages share one session
- **WHEN** multiple messages arrive in the same channel with no thread_ts
- **THEN** agent-manager SHALL route all to the same session (keyed by channel_id alone)

#### Scenario: Thread session idle cleanup
- **WHEN** a thread session has been idle for SESSION_IDLE_TIMEOUT
- **THEN** agent-manager SHALL destroy only that thread's session, not other threads in the same channel
