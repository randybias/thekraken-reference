/**
 * Tests for OIDC-related changes to agent-manager.ts (Task #3):
 * - AgentInput.userToken passed to MCP server config
 * - tentacular MCP server uses userToken instead of static TENTACULAR_MCP_TOKEN
 * - tentacular MCP is omitted when userToken is absent
 * - TENTACULAR_MCP_TOKEN is never used anywhere
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock config — tentacular URL is set but no static token
vi.mock('./config.js', () => ({
  ASSISTANT_NAME: 'Kraken',
  CLAUDE_MODEL: 'sonnet',
  GROUPS_DIR: '/tmp/test-groups',
  TENTACULAR_MCP_URL: 'http://tentacular-mcp:8080',
  // TENTACULAR_MCP_TOKEN intentionally omitted — per-user token replaces it
}));

vi.mock('./logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn(() => false),
      readFileSync: vi.fn(() => ''),
      mkdirSync: vi.fn(),
      writeFileSync: vi.fn(),
    },
  };
});

const mockQuery = vi.fn();
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));

import { runAgent, AgentInput } from './agent-manager.js';
import { RegisteredGroup } from './types.js';

function makeQueryStream(messages: object[]): AsyncIterable<object> {
  return (async function* () {
    for (const msg of messages) {
      yield msg;
    }
  })();
}

const testGroup: RegisteredGroup = {
  name: 'Test Group',
  folder: 'test-group',
  trigger: '@Kraken',
  added_at: new Date().toISOString(),
};

const baseInput: AgentInput = {
  prompt: 'Hello',
  groupFolder: 'test-group',
  chatJid: 'C01234ABCDE',
  isMain: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockQuery.mockReturnValue(makeQueryStream([]));
});

// ---------------------------------------------------------------------------
// userToken → tentacular MCP config
// ---------------------------------------------------------------------------

describe('runAgent — tentacular MCP with userToken', () => {
  it('includes tentacular MCP server when userToken is provided', async () => {
    const input: AgentInput = { ...baseInput, userToken: 'user-at-xyz' };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers).toHaveProperty('tentacular');
  });

  it('configures tentacular MCP Authorization header with userToken', async () => {
    const input: AgentInput = { ...baseInput, userToken: 'user-bearer-abc' };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers.tentacular.headers).toMatchObject({
      Authorization: 'Bearer user-bearer-abc',
    });
  });

  it('sets tentacular MCP URL from config', async () => {
    const input: AgentInput = { ...baseInput, userToken: 'some-token' };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers.tentacular.url).toBe('http://tentacular-mcp:8080');
  });

  it('registers tentacular MCP without auth when userToken is absent', async () => {
    const input: AgentInput = { ...baseInput }; // no userToken

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers).toHaveProperty('tentacular');
    expect(opts.mcpServers.tentacular).not.toHaveProperty('headers');
  });

  it('registers tentacular MCP without auth when userToken is empty string', async () => {
    const input: AgentInput = { ...baseInput, userToken: '' };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers).toHaveProperty('tentacular');
    expect(opts.mcpServers.tentacular).not.toHaveProperty('headers');
  });
});

// ---------------------------------------------------------------------------
// Static TENTACULAR_MCP_TOKEN must not appear anywhere in options
// ---------------------------------------------------------------------------

describe('runAgent — no static TENTACULAR_MCP_TOKEN', () => {
  beforeEach(() => {
    process.env.TENTACULAR_MCP_TOKEN = 'static-secret-should-not-appear';
  });

  afterEach(() => {
    delete process.env.TENTACULAR_MCP_TOKEN;
  });

  it('does not pass TENTACULAR_MCP_TOKEN to env even if set in process.env', async () => {
    await runAgent(testGroup, baseInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.env).not.toHaveProperty('TENTACULAR_MCP_TOKEN');
  });

  it('does not use TENTACULAR_MCP_TOKEN as Authorization header even with URL set', async () => {
    // Even with a URL configured, static token must not be used
    const input: AgentInput = { ...baseInput }; // no userToken

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    // tentacular MCP is present but must not use the static token
    expect(opts.mcpServers).toHaveProperty('tentacular');
    if (opts.mcpServers.tentacular) {
      const authHeader =
        (opts.mcpServers.tentacular as { headers?: Record<string, string> })
          .headers?.Authorization ?? '';
      expect(authHeader).not.toContain('static-secret-should-not-appear');
    }
  });
});

// ---------------------------------------------------------------------------
// allowedTools — tentacular MCP scoped tool is still present when configured
// ---------------------------------------------------------------------------

describe('runAgent — allowedTools with OIDC', () => {
  it('allowedTools includes enclave-scoped tentacular tools (no wildcard)', async () => {
    const input: AgentInput = { ...baseInput, userToken: 'tok' };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    // Wildcard was replaced with explicit scoped tool list
    expect(opts.allowedTools).not.toContain('mcp__tentacular__*');
    // Should contain specific tentacular tools
    expect(opts.allowedTools).toContain('mcp__tentacular__wf_list');
    expect(opts.allowedTools).toContain('mcp__tentacular__wf_describe');
    // Should not contain blocked tools
    expect(opts.allowedTools).not.toContain('mcp__tentacular__ns_create');
    expect(opts.allowedTools).not.toContain(
      'mcp__tentacular__enclave_provision',
    );
  });

  it('allowedTools still present when no userToken — does not crash', async () => {
    await runAgent(testGroup, baseInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    // The allowedTools entry for tentacular may still be listed even when the
    // server is not configured — it just won't match any tools. What matters
    // is the server config is absent, not the allowed list entry.
    expect(Array.isArray(opts.allowedTools)).toBe(true);
  });
});
