import { describe, it, expect, beforeEach, vi } from 'vitest';
import http from 'http';

// Mock logger
vi.mock('./logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { setSlackConnected, startHealthServer } from './health.js';

// Helper: make an HTTP GET request to localhost
function _get(
  _port: number,
  _path: string,
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${_port}${_path}`, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ statusCode: res.statusCode!, body }));
    });
    req.on('error', reject);
  });
}

// Use a unique port per test file to avoid conflicts
const _TEST_PORT = 13001;

// Patch HEALTH_PORT by controlling the module via vi.stubEnv is not viable since
// health.ts hardcodes 3000. We test by importing after setting up a real server
// on the actual port — but that collides in CI. Instead test the handler logic
// directly by creating a minimal server ourselves using the exported functions.

// --- Direct handler logic tests (no real TCP) ---
// We test the request handler logic by constructing mock req/res objects,
// giving us full control without binding to a port.

type MockRes = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  writeHead: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
};

function makeReqRes(
  method: string,
  url: string,
): {
  req: http.IncomingMessage;
  res: MockRes;
} {
  const req = { method, url } as unknown as http.IncomingMessage;
  const res: MockRes = {
    statusCode: 0,
    headers: {},
    body: '',
    writeHead: vi.fn(function (code: number, headers?: Record<string, string>) {
      res.statusCode = code;
      if (headers) res.headers = { ...res.headers, ...headers };
    }),
    end: vi.fn(function (body?: string) {
      res.body = body || '';
    }),
  };
  return { req, res: res as MockRes };
}

// Extract the request handler from startHealthServer by monkey-patching http.createServer
function captureHandler(): (
  req: http.IncomingMessage,
  res: http.ServerResponse,
) => void {
  let captured:
    | ((req: http.IncomingMessage, res: http.ServerResponse) => void)
    | null = null;
  const _origCreate = http.createServer.bind(http);
  vi.spyOn(http, 'createServer').mockImplementationOnce((handler: any) => {
    captured = handler;
    // Return a fake server that does nothing
    return {
      listen: vi.fn((_port: number, cb?: () => void) => {
        cb?.();
      }),
      on: vi.fn(),
    } as unknown as http.Server;
  });
  startHealthServer();
  vi.restoreAllMocks();
  if (!captured) throw new Error('createServer was not called');
  return captured;
}

describe('health handler — /healthz', () => {
  beforeEach(() => {
    setSlackConnected(false);
  });

  it('returns 200 {"status":"ok"} when Slack is connected', () => {
    setSlackConnected(true);
    const handler = captureHandler();
    const { req, res } = makeReqRes('GET', '/healthz');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      status: 'ok',
      slackConnected: true,
    });
  });

  it('returns 503 with reason "disconnected" when Slack is not connected', () => {
    setSlackConnected(false);
    const handler = captureHandler();
    const { req, res } = makeReqRes('GET', '/healthz');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({
      status: 'unhealthy',
      slackConnected: false,
      reason: 'disconnected',
    });
  });

  it('sets Content-Type: application/json on 200', () => {
    setSlackConnected(true);
    const handler = captureHandler();
    const { req, res } = makeReqRes('GET', '/healthz');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.headers['Content-Type']).toBe('application/json');
  });

  it('sets Content-Type: application/json on 503', () => {
    setSlackConnected(false);
    const handler = captureHandler();
    const { req, res } = makeReqRes('GET', '/healthz');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.headers['Content-Type']).toBe('application/json');
  });

  it('returns 404 for unknown paths', () => {
    const handler = captureHandler();
    const { req, res } = makeReqRes('GET', '/unknown');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.statusCode).toBe(404);
  });

  it('returns 404 for non-GET methods', () => {
    const handler = captureHandler();
    const { req, res } = makeReqRes('POST', '/healthz');

    handler(req, res as unknown as http.ServerResponse);

    expect(res.statusCode).toBe(404);
  });

  it('transitions from 503 to 200 when setSlackConnected(true) called', () => {
    const handler = captureHandler();

    setSlackConnected(false);
    const { req: req1, res: res1 } = makeReqRes('GET', '/healthz');
    handler(req1, res1 as unknown as http.ServerResponse);
    expect(res1.statusCode).toBe(503);

    setSlackConnected(true);
    const { req: req2, res: res2 } = makeReqRes('GET', '/healthz');
    handler(req2, res2 as unknown as http.ServerResponse);
    expect(res2.statusCode).toBe(200);
  });

  it('transitions from 200 to 503 when setSlackConnected(false) called', () => {
    const handler = captureHandler();

    setSlackConnected(true);
    const { req: req1, res: res1 } = makeReqRes('GET', '/healthz');
    handler(req1, res1 as unknown as http.ServerResponse);
    expect(res1.statusCode).toBe(200);

    setSlackConnected(false);
    const { req: req2, res: res2 } = makeReqRes('GET', '/healthz');
    handler(req2, res2 as unknown as http.ServerResponse);
    expect(res2.statusCode).toBe(503);
  });
});

describe('startHealthServer', () => {
  it('calls server.listen with port 3000', () => {
    const listenMock = vi.fn((_port: number, cb?: () => void) => {
      cb?.();
    });
    vi.spyOn(http, 'createServer').mockImplementationOnce(
      (_handler: any) =>
        ({
          listen: listenMock,
          on: vi.fn(),
        }) as unknown as http.Server,
    );

    startHealthServer();
    vi.restoreAllMocks();

    expect(listenMock).toHaveBeenCalledWith(3000, expect.any(Function));
  });
});
