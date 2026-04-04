## ADDED Requirements

### Requirement: Agent manager creates SDK sessions per group
The agent-manager SHALL create one Claude Agent SDK session per registered group. Each session SHALL be identified by the group's `folder` property. The session SHALL be initialized with the group's CLAUDE.md content as system prompt context.

#### Scenario: First message to a group creates a new session
- **WHEN** a message arrives for a group with no existing session
- **THEN** agent-manager SHALL create a new Agent SDK session keyed by `group.folder`, load `groups/{folder}/CLAUDE.md` as system prompt, and send the message as a query

#### Scenario: Subsequent messages reuse existing session
- **WHEN** a message arrives for a group with an active session
- **THEN** agent-manager SHALL reuse the existing session, preserving conversation context from prior messages

### Requirement: Agent manager sends queries via SDK query()
The agent-manager SHALL send user messages to Claude via the Agent SDK `query()` function. The query SHALL include the user's message content, the group's system prompt (CLAUDE.md), and the configured MCP tool connections.

#### Scenario: Successful query returns response
- **WHEN** agent-manager sends a query and the SDK returns a response
- **THEN** agent-manager SHALL return the response text to the caller

#### Scenario: Query timeout
- **WHEN** a query exceeds the configured timeout (AGENT_TIMEOUT)
- **THEN** agent-manager SHALL abort the query and return an error status with a timeout message

#### Scenario: SDK error during query
- **WHEN** the Agent SDK throws an error during query execution
- **THEN** agent-manager SHALL catch the error, log it, and return an error status with the error message

### Requirement: Agent manager streams responses
The agent-manager SHALL support streaming responses from the Agent SDK. Partial responses SHALL be emitted via a callback so callers can update Slack messages incrementally.

#### Scenario: Streaming output callback
- **WHEN** the Agent SDK emits partial text during a query
- **THEN** agent-manager SHALL invoke the streaming callback with the partial text

#### Scenario: Streaming completes
- **WHEN** the Agent SDK finishes streaming a response
- **THEN** agent-manager SHALL invoke a completion callback with the full response text

### Requirement: Agent manager loads CLAUDE.md at query time
The agent-manager SHALL read `groups/{folder}/CLAUDE.md` each time a query is sent, not at session creation time. This ensures edits to CLAUDE.md take effect on the next message without restart.

#### Scenario: CLAUDE.md updated between messages
- **WHEN** CLAUDE.md is modified between two messages to the same group
- **THEN** the second query SHALL use the updated CLAUDE.md content as system prompt

#### Scenario: CLAUDE.md does not exist
- **WHEN** a group has no CLAUDE.md file
- **THEN** agent-manager SHALL use a default system prompt identifying the bot as The Kraken

### Requirement: Agent manager respects concurrency limits
The agent-manager SHALL limit the number of concurrent SDK queries to MAX_CONCURRENT_SESSIONS. Excess queries SHALL be queued and processed when a slot becomes available.

#### Scenario: Concurrent limit reached
- **WHEN** MAX_CONCURRENT_SESSIONS queries are already in progress and a new query arrives
- **THEN** the new query SHALL be queued and processed when a running query completes

### Requirement: Agent manager cleans up idle sessions
The agent-manager SHALL destroy sessions that have been idle (no queries) for longer than SESSION_IDLE_TIMEOUT. This prevents unbounded memory growth.

#### Scenario: Session idle timeout
- **WHEN** a session has received no queries for SESSION_IDLE_TIMEOUT milliseconds
- **THEN** agent-manager SHALL destroy the session and free its resources

#### Scenario: New message after session cleanup
- **WHEN** a message arrives for a group whose session was cleaned up
- **THEN** agent-manager SHALL create a fresh session (conversation history is lost)
