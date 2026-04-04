## ADDED Requirements

### Requirement: Cursor advances only after successful processing
The system SHALL NOT advance the message cursor (`lastAgentTimestamp[cursorKey]`) until after `runAgent()` completes and output has been sent to the user.

#### Scenario: Successful agent processing
- **WHEN** a message is processed and the agent produces output
- **THEN** the cursor SHALL advance to the newest message timestamp
- **AND** the state SHALL be persisted via `saveState()`

#### Scenario: Agent error with output already sent
- **WHEN** `runAgent()` returns an error but output was already sent to the user (`outputSentToUser === true`)
- **THEN** the cursor SHALL advance to prevent duplicate responses on retry

#### Scenario: Agent error with no output sent
- **WHEN** `runAgent()` returns an error and no output was sent to the user
- **THEN** the cursor SHALL remain at `previousCursor` to allow automatic retry on the next poll cycle
- **AND** `processGroupMessages` SHALL return `false`

#### Scenario: Pod killed during processing
- **WHEN** the pod is killed while `runAgent()` is in progress
- **THEN** on restart, the cursor SHALL still be at `previousCursor` (never advanced)
- **AND** the missed messages SHALL be reprocessed

### Requirement: OIDC auth does not advance cursor
The system SHALL NOT advance the cursor when OIDC authentication is pending.

#### Scenario: OIDC auth initiated
- **WHEN** a user message triggers OIDC device auth flow
- **THEN** the cursor SHALL remain at `previousCursor`
- **AND** the function SHALL return `true` to indicate the message was handled (queued for auth)

### Requirement: Piped messages advance cursor independently
The system SHALL advance the cursor for piped messages (follow-up messages sent to an active agent stream) immediately upon successful delivery to the stream.

#### Scenario: Follow-up message piped to active agent
- **WHEN** `queue.sendMessage()` succeeds for a follow-up message
- **THEN** the cursor SHALL advance for that cursor key
- **AND** `saveState()` SHALL be called
