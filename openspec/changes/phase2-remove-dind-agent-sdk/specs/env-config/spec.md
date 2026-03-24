## MODIFIED Requirements

### Requirement: Environment configuration for The Kraken v2
The config module SHALL export environment configuration for the Agent SDK and tentacular-mcp connection. Container-related configuration (CONTAINER_IMAGE, CONTAINER_TIMEOUT, CONTAINER_MAX_OUTPUT_SIZE, ONECLI_URL, MAX_CONCURRENT_CONTAINERS, DOCKER_HOST) SHALL be removed. The following new variables SHALL be supported:

- `ANTHROPIC_API_KEY` (required): API key for Claude Agent SDK
- `ANTHROPIC_MODEL` (optional, default: `claude-sonnet-4-20250514`): Model to use for agent queries
- `TENTACULAR_MCP_URL` (required for K8s tools): URL of the tentacular-mcp server
- `TENTACULAR_MCP_TOKEN` (required for K8s tools): Bearer token for tentacular-mcp auth
- `AGENT_TIMEOUT` (optional, default: 300000): Maximum time in ms for a single agent query
- `MAX_CONCURRENT_SESSIONS` (optional, default: 5): Maximum concurrent Agent SDK sessions
- `SESSION_IDLE_TIMEOUT` (optional, default: 1800000): Idle timeout in ms before session cleanup

#### Scenario: All required variables set
- **WHEN** ANTHROPIC_API_KEY is set in .env or process.env
- **THEN** config module SHALL export all values with defaults applied for optional variables

#### Scenario: Missing ANTHROPIC_API_KEY
- **WHEN** ANTHROPIC_API_KEY is not set
- **THEN** the process SHALL fail at startup with a clear error message indicating the missing variable

#### Scenario: Missing MCP credentials
- **WHEN** TENTACULAR_MCP_URL or TENTACULAR_MCP_TOKEN is not set
- **THEN** config module SHALL export empty strings and log a warning (bot starts but K8s tools are unavailable)
