/**
 * Reusable MCP HTTP client for direct tool calls outside the agent pipeline.
 *
 * Used for operations that must bypass agent tool scoping (e.g., enclave
 * provisioning from uninitialized channels, where the agent isn't running).
 *
 * Mirrors the session management pattern from index.ts (mcpInitSession /
 * mcpCall) but is stateless with respect to the rest of the orchestrator.
 */

import { TENTACULAR_MCP_URL } from './config.js';
import { logger } from './logger.js';

/**
 * Per-token MCP session cache. The MCP server (Streamable HTTP transport)
 * requires an `initialize` handshake before `tools/call`. Each unique
 * auth token gets its own session ID.
 */
const mcpSessions = new Map<string, string>();

async function initSession(token: string): Promise<string> {
  const cacheKey = token || '__anonymous__';
  const existing = mcpSessions.get(cacheKey);
  if (existing) return existing;

  const response = await fetch(TENTACULAR_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'thekraken', version: '0.9.0' },
      },
      id: crypto.randomUUID(),
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`MCP initialize failed (${response.status}): ${body}`);
  }

  const sessionId = response.headers.get('mcp-session-id');
  if (!sessionId) {
    throw new Error('MCP server did not return mcp-session-id header');
  }

  // Drain the response body (SSE stream) to extract the JSON result
  await response.text();

  mcpSessions.set(cacheKey, sessionId);
  logger.debug({ sessionId }, 'MCP session initialized (mcp-client)');
  return sessionId;
}

/**
 * Parse a Streamable HTTP (SSE) response from the MCP server.
 * The response body contains `event: message\ndata: {...}\n\n` lines.
 */
function parseSseResponse(body: string): {
  error?: { message: string };
  result?: { content?: Array<{ text: string }>; isError?: boolean };
} {
  for (const line of body.split('\n')) {
    if (line.startsWith('data: ')) {
      return JSON.parse(line.slice(6));
    }
  }
  // Try parsing the whole body as JSON (non-SSE fallback)
  return JSON.parse(body);
}

/**
 * Make a direct MCP tool call, bypassing the agent's tool pipeline.
 *
 * @param tool Short tool name (e.g., "enclave_provision")
 * @param params Tool arguments
 * @param token User OIDC token (or empty string for anonymous/bot calls)
 */
export async function directMcpCall(
  tool: string,
  params: Record<string, unknown>,
  token: string,
): Promise<unknown> {
  if (!TENTACULAR_MCP_URL) {
    throw new Error('TENTACULAR_MCP_URL not configured');
  }

  let sessionId: string;
  try {
    sessionId = await initSession(token);
  } catch {
    // Clear cached session on init failure and retry once
    mcpSessions.delete(token || '__anonymous__');
    sessionId = await initSession(token);
  }

  const response = await fetch(TENTACULAR_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'mcp-session-id': sessionId,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: tool, arguments: params },
      id: crypto.randomUUID(),
    }),
  });

  const body = await response.text();

  if (!response.ok) {
    // Session may have expired — clear cache and throw
    mcpSessions.delete(token || '__anonymous__');
    throw new Error(`MCP call failed (${response.status}): ${body}`);
  }

  const json = parseSseResponse(body);

  if (json.error) throw new Error(json.error.message);

  // MCP tool-level error (tool ran but returned isError: true)
  if (json.result?.isError) {
    const errText =
      json.result.content?.[0]?.text || 'MCP tool error (no detail)';
    throw new Error(errText);
  }

  const text = json.result?.content?.[0]?.text;
  if (!text) {
    logger.debug({ tool, body }, 'MCP tool returned empty content');
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
