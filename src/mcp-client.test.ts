import { describe, it, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Build a mock Response object that fetch() can return.
 */
function mockResponse(opts: {
  ok: boolean;
  status: number;
  body: string;
  sessionId?: string;
}): Response {
  return {
    ok: opts.ok,
    status: opts.status,
    headers: {
      get: (name: string) =>
        name === 'mcp-session-id' ? (opts.sessionId ?? null) : null,
    },
    text: vi.fn().mockResolvedValue(opts.body),
  } as unknown as Response;
}

/**
 * SSE-formatted response body (single data line).
 */
function sseBody(payload: object): string {
  return `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
}

// ---------------------------------------------------------------------------
// Reset module state between tests — the session cache is module-level.
// We re-import the module fresh for each test group by resetting modules.
// ---------------------------------------------------------------------------

/**
 * Re-establish module mocks before each test.
 * vi.resetModules() clears the mock registry so vi.doMock must follow.
 */
beforeEach(() => {
  vi.resetModules();
  // Re-mock after reset so dynamic import() in each test picks up these mocks.
  vi.doMock('./config.js', () => ({
    TENTACULAR_MCP_URL: 'http://mcp.example.com',
  }));
  vi.doMock('./logger.js', () => ({
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  }));
  vi.stubGlobal('fetch', vi.fn());
  // crypto.randomUUID is available in Node 20+ but stub it for determinism
  vi.stubGlobal('crypto', {
    randomUUID: vi.fn().mockReturnValue('test-uuid-1234'),
  });
});

// ---------------------------------------------------------------------------
// directMcpCall — basic flow
// ---------------------------------------------------------------------------

describe('directMcpCall — basic request flow', () => {
  it('sends initialize then tools/call, returns parsed JSON result', async () => {
    const fetchMock = vi.fn();

    // First call: initialize
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({
          jsonrpc: '2.0',
          id: 'test-uuid-1234',
          result: { protocolVersion: '2024-11-05', capabilities: {} },
        }),
        sessionId: 'sess-abc',
      }),
    );

    // Second call: tools/call
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({
          jsonrpc: '2.0',
          id: 'test-uuid-1234',
          result: { content: [{ text: JSON.stringify({ status: 'ok' }) }] },
        }),
        sessionId: 'sess-abc',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);

    // Re-import after stubbing to get fresh module state
    const { directMcpCall: call } = await import('./mcp-client.js');
    const result = await call('enclave_list', {}, 'token-xyz');

    expect(result).toEqual({ status: 'ok' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends Authorization header when token is provided', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sess-tok',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'sess-tok',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');
    await call('wf_list', {}, 'my-token');

    const initCall = fetchMock.mock.calls[0];
    expect(initCall[1].headers['Authorization']).toBe('Bearer my-token');

    const toolCall = fetchMock.mock.calls[1];
    expect(toolCall[1].headers['Authorization']).toBe('Bearer my-token');
  });

  it('omits Authorization header for anonymous (empty token)', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sess-anon',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'sess-anon',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');
    await call('wf_list', {}, '');

    const initCall = fetchMock.mock.calls[0];
    expect(initCall[1].headers['Authorization']).toBeUndefined();
  });

  it('sends tools/call with correct JSON-RPC body', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sess-body',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '"hello"' }] } }),
        sessionId: 'sess-body',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');
    await call('my_tool', { foo: 'bar' }, 'tok');

    const toolCall = fetchMock.mock.calls[1];
    const body = JSON.parse(toolCall[1].body);
    expect(body.jsonrpc).toBe('2.0');
    expect(body.method).toBe('tools/call');
    expect(body.params).toEqual({ name: 'my_tool', arguments: { foo: 'bar' } });
  });

  it('sends mcp-session-id header on tools/call', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'the-session-id',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'the-session-id',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');
    await call('wf_list', {}, 'tok');

    const toolCall = fetchMock.mock.calls[1];
    expect(toolCall[1].headers['mcp-session-id']).toBe('the-session-id');
  });
});

// ---------------------------------------------------------------------------
// Session caching
// ---------------------------------------------------------------------------

describe('directMcpCall — session caching', () => {
  it('reuses session on second call (no second initialize)', async () => {
    const fetchMock = vi.fn();

    // initialize (first call only)
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'cached-sess',
      }),
    );
    // tools/call #1
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'cached-sess',
      }),
    );
    // tools/call #2 (no new initialize)
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'cached-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await call('wf_list', {}, 'tok');
    await call('wf_describe', { name: 'my-wf' }, 'tok');

    // 1 init + 2 tool calls = 3 total
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Second tool call also uses the cached session id
    const secondToolCall = fetchMock.mock.calls[2];
    expect(secondToolCall[1].headers['mcp-session-id']).toBe('cached-sess');
  });

  it('uses separate sessions for different tokens', async () => {
    const fetchMock = vi.fn();

    // init for token-a
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sess-a',
      }),
    );
    // tool call for token-a
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'sess-a',
      }),
    );
    // init for token-b
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sess-b',
      }),
    );
    // tool call for token-b
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'sess-b',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await call('wf_list', {}, 'token-a');
    await call('wf_list', {}, 'token-b');

    // 2 inits + 2 tool calls = 4
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

// ---------------------------------------------------------------------------
// Session retry on init failure
// ---------------------------------------------------------------------------

describe('directMcpCall — session retry on init failure', () => {
  it('retries initialize once when first init throws, then succeeds', async () => {
    const fetchMock = vi.fn();

    // First init: network error
    fetchMock.mockRejectedValueOnce(new Error('network failure'));
    // Retry init: success
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'retry-sess',
      }),
    );
    // tools/call
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: '{}' }] } }),
        sessionId: 'retry-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    const result = await call('wf_list', {}, 'retry-tok');
    expect(result).toEqual({});
    // failed init + retry init + tool call = 3
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('throws when both init attempts fail', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockRejectedValueOnce(new Error('first failure'));
    fetchMock.mockRejectedValueOnce(new Error('second failure'));

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('wf_list', {}, 'fail-tok')).rejects.toThrow(
      'second failure',
    );
  });
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe('directMcpCall — error handling', () => {
  it('throws when tools/call HTTP status is not ok', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'err-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 401,
        body: 'unauthorized',
        sessionId: 'err-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('wf_list', {}, 'bad-tok')).rejects.toThrow('401');
  });

  it('throws when initialize returns non-ok status', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 503,
        body: 'service unavailable',
        sessionId: undefined,
      }),
    );
    // Retry also fails
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 503,
        body: 'service unavailable',
        sessionId: undefined,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('wf_list', {}, 'tok')).rejects.toThrow('503');
  });

  it('throws when initialize response has no mcp-session-id header', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: undefined, // no session id header
      }),
    );
    // Retry also has no session id
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: undefined,
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('wf_list', {}, 'tok')).rejects.toThrow('mcp-session-id');
  });

  it('throws when MCP tool returns isError: true', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'iserr-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({
          jsonrpc: '2.0',
          id: 'test-uuid-1234',
          result: {
            content: [{ text: 'namespace "my-enclave" already exists' }],
            isError: true,
          },
        }),
        sessionId: 'iserr-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('enclave_provision', {}, 'tok')).rejects.toThrow(
      'namespace "my-enclave" already exists',
    );
  });

  it('throws generic message when isError has no content text', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'iserr2-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({
          jsonrpc: '2.0',
          id: 'test-uuid-1234',
          result: { content: [], isError: true },
        }),
        sessionId: 'iserr2-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('enclave_provision', {}, 'tok')).rejects.toThrow(
      'MCP tool error (no detail)',
    );
  });

  it('throws when JSON-RPC error field is present', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'rpc-err-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({
          jsonrpc: '2.0',
          id: 'test-uuid-1234',
          error: { message: 'tool not found', code: -32601 },
        }),
        sessionId: 'rpc-err-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    await expect(call('missing_tool', {}, 'tok')).rejects.toThrow(
      'tool not found',
    );
  });

  it('throws when TENTACULAR_MCP_URL is empty', async () => {
    // beforeEach already called vi.resetModules() + vi.doMock for config.
    // Override the config mock with an empty URL before importing.
    vi.doMock('./config.js', () => ({ TENTACULAR_MCP_URL: '' }));

    const { directMcpCall: call } = await import('./mcp-client.js');
    await expect(call('wf_list', {}, '')).rejects.toThrow(
      'TENTACULAR_MCP_URL not configured',
    );
  });
});

// ---------------------------------------------------------------------------
// SSE response parsing
// ---------------------------------------------------------------------------

describe('directMcpCall — SSE response parsing', () => {
  it('parses result from SSE data line', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'sse-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: 'event: message\ndata: {"result":{"content":[{"text":"{\\"key\\":\\"value\\"}"}]}}\n\n',
        sessionId: 'sse-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    const result = await call('any_tool', {}, 'tok');
    expect(result).toEqual({ key: 'value' });
  });

  it('falls back to plain JSON when no data: prefix present', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'plain-sess',
      }),
    );
    // Plain JSON body (non-SSE fallback)
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: JSON.stringify({
          result: { content: [{ text: JSON.stringify({ plain: true }) }] },
        }),
        sessionId: 'plain-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    const result = await call('any_tool', {}, 'tok');
    expect(result).toEqual({ plain: true });
  });

  it('returns empty object when result has no content', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'no-content-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }), // no content array
        sessionId: 'no-content-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    const result = await call('any_tool', {}, 'tok');
    expect(result).toEqual({});
  });

  it('returns raw text string when result text is not valid JSON', async () => {
    const fetchMock = vi.fn();

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: {} }),
        sessionId: 'text-sess',
      }),
    );
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: sseBody({ result: { content: [{ text: 'plain text result' }] } }),
        sessionId: 'text-sess',
      }),
    );

    vi.stubGlobal('fetch', fetchMock);
    const { directMcpCall: call } = await import('./mcp-client.js');

    const result = await call('any_tool', {}, 'tok');
    expect(result).toBe('plain text result');
  });
});
