import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock config before any imports that transitively read it
vi.mock('./config.js', () => ({
  ASSISTANT_NAME: 'Kraken',
  CLAUDE_MODEL: 'sonnet',
  GROUPS_DIR: '/tmp/test-groups',
  TENTACULAR_MCP_URL: '',
}));

// Mock logger
vi.mock('./logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock fs — we need to control existsSync/readFileSync/mkdirSync/writeFileSync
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

// Mock the SDK — query() returns an AsyncIterable
const mockQuery = vi.fn();
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (...args: unknown[]) => mockQuery(...args),
}));

import { runAgent, AgentInput, AgentHandle } from './agent-manager.js';
import { RegisteredGroup } from './types.js';

// Helper: build an async generator that yields the given messages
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

const testInput: AgentInput = {
  prompt: 'Hello',
  groupFolder: 'test-group',
  chatJid: 'C01234ABCDE',
  isMain: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockQuery.mockReturnValue(makeQueryStream([]));
});

// --- Basic success path ---

describe('runAgent — result handling', () => {
  it('returns success with result text from SDK result message', async () => {
    mockQuery.mockReturnValue(
      makeQueryStream([
        { type: 'system', subtype: 'init', session_id: 'sess-001' },
        { type: 'result', subtype: 'success', result: 'Hello from agent' },
      ]),
    );

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.status).toBe('success');
    expect(result.result).toBe('Hello from agent');
    expect(result.newSessionId).toBe('sess-001');
  });

  it('captures newSessionId from system/init message', async () => {
    mockQuery.mockReturnValue(
      makeQueryStream([
        { type: 'system', subtype: 'init', session_id: 'sess-xyz' },
        { type: 'result', subtype: 'success', result: 'ok' },
      ]),
    );

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.newSessionId).toBe('sess-xyz');
  });

  it('returns null result when SDK result message has no text', async () => {
    mockQuery.mockReturnValue(
      makeQueryStream([
        { type: 'system', subtype: 'init', session_id: 'sess-002' },
        { type: 'result', subtype: 'success' }, // no result field
      ]),
    );

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.status).toBe('success');
    expect(result.result).toBeNull();
  });

  it('returns success with null result when no result message in stream', async () => {
    mockQuery.mockReturnValue(
      makeQueryStream([
        { type: 'system', subtype: 'init', session_id: 'sess-003' },
        { type: 'assistant', message: { role: 'assistant', content: [] } },
      ]),
    );

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.status).toBe('success');
    expect(result.result).toBeNull();
  });

  it('calls onOutput for each result message', async () => {
    mockQuery.mockReturnValue(
      makeQueryStream([
        { type: 'system', subtype: 'init', session_id: 'sess-004' },
        { type: 'result', subtype: 'success', result: 'Part 1' },
        { type: 'result', subtype: 'success', result: 'Part 2' },
      ]),
    );

    const onOutput = vi.fn(async () => {});
    await runAgent(testGroup, testInput, () => {}, onOutput);

    expect(onOutput).toHaveBeenCalledTimes(2);
    expect(onOutput).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ result: 'Part 1' }),
    );
    expect(onOutput).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ result: 'Part 2' }),
    );
  });
});

// --- Error handling ---

describe('runAgent — error handling', () => {
  it('returns error when SDK query() throws', async () => {
    mockQuery.mockImplementation(async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'sess-err' };
      throw new Error('API connection refused');
    });

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.status).toBe('error');
    expect(result.error).toContain('API connection refused');
  });

  it('includes newSessionId in error output when session was initialized before throw', async () => {
    mockQuery.mockImplementation(async function* () {
      yield { type: 'system', subtype: 'init', session_id: 'sess-partial' };
      throw new Error('mid-stream failure');
    });

    const result = await runAgent(testGroup, testInput, () => {});

    expect(result.status).toBe('error');
    expect(result.newSessionId).toBe('sess-partial');
  });
});

// --- Session resumption ---

describe('runAgent — session resumption', () => {
  it('passes sessionId to query options.resume', async () => {
    const inputWithSession: AgentInput = {
      ...testInput,
      sessionId: 'existing-session-123',
    };

    await runAgent(testGroup, inputWithSession, () => {});

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          resume: 'existing-session-123',
        }),
      }),
    );
  });

  it('passes undefined resume when no sessionId provided', async () => {
    await runAgent(testGroup, testInput, () => {});

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          resume: undefined,
        }),
      }),
    );
  });
});

// --- query() options verification ---

describe('runAgent — query options', () => {
  it('sets cwd to the group folder path', async () => {
    await runAgent(testGroup, testInput, () => {});

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          cwd: '/tmp/test-groups/test-group',
        }),
      }),
    );
  });

  it('sets permissionMode to bypassPermissions', async () => {
    await runAgent(testGroup, testInput, () => {});

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          permissionMode: 'bypassPermissions',
        }),
      }),
    );
  });

  it('sets allowDangerouslySkipPermissions', async () => {
    await runAgent(testGroup, testInput, () => {});

    expect(mockQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          allowDangerouslySkipPermissions: true,
        }),
      }),
    );
  });

  it('includes kraken MCP server with correct env vars', async () => {
    const input: AgentInput = {
      ...testInput,
      chatJid: 'C09876XYZ',
      groupFolder: 'my-group',
      isMain: true,
      threadTs: 'ts-12345',
    };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers).toHaveProperty('kraken');
    expect(opts.mcpServers.kraken.env).toMatchObject({
      KRAKEN_CHAT_JID: 'C09876XYZ',
      KRAKEN_GROUP_FOLDER: 'my-group',
      KRAKEN_IS_MAIN: '1',
      KRAKEN_THREAD_TS: 'ts-12345',
    });
  });

  it('sets KRAKEN_IS_MAIN to "0" for non-main groups', async () => {
    const input: AgentInput = { ...testInput, isMain: false };

    await runAgent(testGroup, input, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers.kraken.env.KRAKEN_IS_MAIN).toBe('0');
  });

  it('sets KRAKEN_THREAD_TS to empty string when threadTs is absent', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers.kraken.env.KRAKEN_THREAD_TS).toBe('');
  });

  it('does NOT include tentacular MCP server when URL is not configured', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.mcpServers).not.toHaveProperty('tentacular');
  });
});

// --- allowedTools security ---

describe('runAgent — allowedTools', () => {
  it('passes an explicit allowedTools list to query()', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(Array.isArray(opts.allowedTools)).toBe(true);
    expect(opts.allowedTools.length).toBeGreaterThan(0);
  });

  it('allowedTools does not contain a bare wildcard', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.allowedTools).not.toContain('*');
  });

  it('allowedTools does not contain a catch-all mcp wildcard', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.allowedTools).not.toContain('mcp__*');
  });

  it('allowedTools includes expected standard tools', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    for (const tool of ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep']) {
      expect(opts.allowedTools).toContain(tool);
    }
  });

  it('allowedTools includes scoped kraken MCP wildcard', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.allowedTools).toContain('mcp__kraken__*');
  });
});

// --- env filtering security (HIGH-1) ---

describe('runAgent — env filtering', () => {
  beforeEach(() => {
    // Inject secrets into process.env to simulate the host environment
    process.env.SLACK_BOT_TOKEN = 'xoxb-test-secret';
    process.env.SLACK_APP_TOKEN = 'xapp-test-secret';
    process.env.OIDC_CLIENT_SECRET = 'oidc-secret';
  });

  afterEach(() => {
    delete process.env.SLACK_BOT_TOKEN;
    delete process.env.SLACK_APP_TOKEN;
    delete process.env.OIDC_CLIENT_SECRET;
  });

  it('does not pass SLACK_BOT_TOKEN to query()', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.env).not.toHaveProperty('SLACK_BOT_TOKEN');
  });

  it('does not pass SLACK_APP_TOKEN to query()', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.env).not.toHaveProperty('SLACK_APP_TOKEN');
  });

  it('does not pass OIDC_CLIENT_SECRET to query()', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.env).not.toHaveProperty('OIDC_CLIENT_SECRET');
  });

  it('env only contains the expected allowlisted keys', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    const envKeys = Object.keys(opts.env).filter(
      (k) => opts.env[k] !== undefined,
    );
    for (const key of envKeys) {
      expect([
        'HOME',
        'PATH',
        'NODE_PATH',
        'ANTHROPIC_API_KEY',
        'TZ',
      ]).toContain(key);
    }
  });
});

// --- Hooks ---

describe('runAgent — hooks', () => {
  it('passes hooks with PreCompact entry to query()', async () => {
    await runAgent(testGroup, testInput, () => {});

    const opts = mockQuery.mock.calls[0][0].options;
    expect(opts.hooks).toBeDefined();
    expect(opts.hooks.PreCompact).toBeDefined();
    expect(Array.isArray(opts.hooks.PreCompact)).toBe(true);
    expect(opts.hooks.PreCompact.length).toBeGreaterThan(0);
    expect(typeof opts.hooks.PreCompact[0].hooks[0]).toBe('function');
  });
});

// --- AgentHandle ---

describe('runAgent — AgentHandle', () => {
  it('calls onHandle synchronously before query resolves', async () => {
    let handleReceivedAt: 'sync' | 'async' = 'async';
    let queryStarted = false;

    mockQuery.mockImplementation(async function* () {
      queryStarted = true;
      yield { type: 'system', subtype: 'init', session_id: 's' };
    });

    const runPromise = runAgent(testGroup, testInput, (handle) => {
      // If query hasn't started yet, this fired synchronously
      handleReceivedAt = queryStarted ? 'async' : 'sync';
      expect(handle).toHaveProperty('sendMessage');
      expect(handle).toHaveProperty('close');
    });

    await runPromise;
    expect(handleReceivedAt).toBe('sync');
  });

  it('handle.close() ends the stream (stream.done becomes true)', async () => {
    let capturedHandle: AgentHandle | null = null;

    mockQuery.mockImplementation(async function* () {
      yield { type: 'system', subtype: 'init', session_id: 's' };
      yield { type: 'result', subtype: 'success', result: 'done' };
    });

    await runAgent(testGroup, testInput, (h) => {
      capturedHandle = h;
    });

    // After query completes, close() should be safe to call (no-op, stream already done)
    expect(() => capturedHandle!.close()).not.toThrow();
  });

  it('handle.sendMessage returns false after stream is closed', async () => {
    let capturedHandle: AgentHandle | null = null;

    mockQuery.mockReturnValue(makeQueryStream([]));

    await runAgent(testGroup, testInput, (h) => {
      capturedHandle = h;
      // Close immediately
      h.close();
    });

    const sent = capturedHandle!.sendMessage('late message');
    expect(sent).toBe(false);
  });
});

// --- Scheduled task prompt prefix ---

describe('runAgent — scheduled task', () => {
  it('prefixes prompt with SCHEDULED TASK marker when isScheduledTask=true', async () => {
    const capturedPrompts: string[] = [];

    mockQuery.mockImplementation(async function* (opts: {
      prompt: AsyncIterable<{ message: { content: string } }>;
    }) {
      for await (const msg of opts.prompt) {
        capturedPrompts.push(msg.message.content);
        break; // just capture first message
      }
      yield; // satisfy require-yield
    });

    const input: AgentInput = {
      ...testInput,
      prompt: 'Check the logs',
      isScheduledTask: true,
    };

    await runAgent(testGroup, input, (h) => h.close());

    expect(capturedPrompts[0]).toContain('[SCHEDULED TASK');
    expect(capturedPrompts[0]).toContain('Check the logs');
  });

  it('does not prefix prompt when isScheduledTask is false', async () => {
    const capturedPrompts: string[] = [];

    mockQuery.mockImplementation(async function* (opts: {
      prompt: AsyncIterable<{ message: { content: string } }>;
    }) {
      for await (const msg of opts.prompt) {
        capturedPrompts.push(msg.message.content);
        break;
      }
      yield; // satisfy require-yield
    });

    const input: AgentInput = {
      ...testInput,
      prompt: 'Hello',
      isScheduledTask: false,
    };

    await runAgent(testGroup, input, (h) => h.close());

    expect(capturedPrompts[0]).toBe('Hello');
  });
});
