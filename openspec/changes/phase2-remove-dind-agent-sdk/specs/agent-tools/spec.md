## ADDED Requirements

### Requirement: Agent tools runs as stdio MCP server
The agent-tools module SHALL implement an MCP stdio server named `kraken` (renamed from `nanoclaw`). The SDK spawns this as a separate process. Communication between the MCP server and the host orchestrator SHALL use file-based IPC (same pattern as NanoClaw, local paths instead of container volume mounts).

#### Scenario: SDK spawns MCP server
- **WHEN** the Agent SDK starts a query
- **THEN** it SHALL spawn agent-tools as an stdio MCP server process named `kraken`

#### Scenario: MCP server connects to tentacular-mcp
- **WHEN** TENTACULAR_MCP_URL and TENTACULAR_MCP_TOKEN are configured
- **THEN** the MCP server SHALL proxy tool calls to the tentacular-mcp HTTP server using bearer token auth

#### Scenario: MCP server without tentacular-mcp credentials
- **WHEN** TENTACULAR_MCP_URL or TENTACULAR_MCP_TOKEN is empty
- **THEN** the MCP server SHALL start but K8s tools SHALL be unavailable, with a warning logged

### Requirement: send_message tool supports threads
The `send_message` MCP tool SHALL accept an optional `threadTs` field in its payload. When present, the host orchestrator SHALL route the message to the specified Slack thread.

#### Scenario: send_message with threadTs
- **WHEN** the agent calls `send_message` with `threadTs` in the payload
- **THEN** the IPC message written to disk SHALL include `threadTs` and the host SHALL reply in that thread

#### Scenario: send_message without threadTs
- **WHEN** the agent calls `send_message` without `threadTs`
- **THEN** the message SHALL be posted at channel level

### Requirement: register_group tool removed
The `register_group` MCP tool SHALL NOT exist in thekraken2. Slack channels are configured statically, not dynamically registered by agents.

#### Scenario: Agent attempts group registration
- **WHEN** an agent attempts to call a `register_group` tool
- **THEN** the tool SHALL not be listed in the MCP server's tool inventory

### Requirement: Agent tools provides SKILL.md as tool documentation
The agent-tools module SHALL load the bundled SKILL.md file and include it as part of the system prompt so the agent understands how to use tentacular-mcp tools.

#### Scenario: SKILL.md exists
- **WHEN** the bundled SKILL.md file is present at the configured path
- **THEN** agent-tools SHALL return its content for inclusion in the system prompt

#### Scenario: SKILL.md missing
- **WHEN** the bundled SKILL.md file does not exist
- **THEN** agent-tools SHALL log a warning and return an empty string (agent will discover tools via MCP protocol)
