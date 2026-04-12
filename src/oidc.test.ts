import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock logger before any module import
vi.mock('./logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

// Mock db.js at the top level — vi.mock is hoisted and cannot reference
// variables defined later in the file.  We start with sensible defaults
// and override per-describe with mockReturnValue / mockImplementation.
vi.mock('./db.js', () => ({
  getUserToken: vi.fn().mockReturnValue(undefined),
  setUserToken: vi.fn(),
  deleteUserToken: vi.fn(),
  getAllUserTokens: vi.fn().mockReturnValue([]),
}));

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * oidc.ts does NOT use OIDC discovery — it builds endpoint URLs directly
 * from OIDC_ISSUER:
 *   device auth: {OIDC_ISSUER}/protocol/openid-connect/auth/device
 *   token:       {OIDC_ISSUER}/protocol/openid-connect/token
 */
const ISSUER = 'https://keycloak.example.com/realms/test';
const DEVICE_ENDPOINT = `${ISSUER}/protocol/openid-connect/auth/device`;
const TOKEN_ENDPOINT = `${ISSUER}/protocol/openid-connect/token`;

function makeFetchResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

function setupEnv(
  overrides: Partial<Record<string, string>> = {},
): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {
    OIDC_ISSUER: process.env.OIDC_ISSUER,
    OIDC_CLIENT_ID: process.env.OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET: process.env.OIDC_CLIENT_SECRET,
  };
  process.env.OIDC_ISSUER = overrides.OIDC_ISSUER ?? ISSUER;
  process.env.OIDC_CLIENT_ID = overrides.OIDC_CLIENT_ID ?? 'test-client';
  process.env.OIDC_CLIENT_SECRET =
    overrides.OIDC_CLIENT_SECRET ?? 'test-secret';
  return saved;
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
}

// Canonical raw device auth response from Keycloak
const DEVICE_AUTH_RESPONSE = {
  device_code: 'dev-code-abc',
  user_code: 'XXXX-YYYY',
  verification_uri: 'https://keycloak.example.com/device',
  verification_uri_complete:
    'https://keycloak.example.com/device?user_code=XXXX-YYYY',
  expires_in: 300,
  interval: 5,
};

// Canonical token response from the token endpoint
const TOKEN_RESPONSE = {
  access_token: 'at-abc',
  refresh_token: 'rt-xyz',
  expires_in: 3600,
  token_type: 'Bearer',
  id_token: 'id-tok',
};

// ---------------------------------------------------------------------------
// initiateDeviceAuth
// ---------------------------------------------------------------------------

describe('initiateDeviceAuth', () => {
  let initiateDeviceAuth: () => Promise<unknown>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();
    const mod = await import('./oidc.js');
    initiateDeviceAuth = mod.initiateDeviceAuth;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('POSTs to the device auth endpoint derived from OIDC_ISSUER', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(DEVICE_AUTH_RESPONSE));

    await initiateDeviceAuth();

    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DEVICE_ENDPOINT);
    expect(opts.method).toBe('POST');
  });

  it('includes client_id and client_secret in POST body', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(DEVICE_AUTH_RESPONSE));

    await initiateDeviceAuth();

    const [, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = opts.body?.toString() ?? '';
    expect(body).toContain('client_id=test-client');
    expect(body).toContain('client_secret=test-secret');
  });

  it('returns the raw DeviceAuthResponse from Keycloak', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(DEVICE_AUTH_RESPONSE));

    const result = (await initiateDeviceAuth()) as typeof DEVICE_AUTH_RESPONSE;

    expect(result.device_code).toBe('dev-code-abc');
    expect(result.user_code).toBe('XXXX-YYYY');
    expect(result.verification_uri).toBe('https://keycloak.example.com/device');
    expect(result.verification_uri_complete).toBe(
      'https://keycloak.example.com/device?user_code=XXXX-YYYY',
    );
    expect(result.expires_in).toBe(300);
    expect(result.interval).toBe(5);
  });

  it('throws when OIDC_ISSUER is not set', async () => {
    delete process.env.OIDC_ISSUER;
    await expect(initiateDeviceAuth()).rejects.toThrow('OIDC_ISSUER');
  });

  it('throws when OIDC_CLIENT_ID is not set', async () => {
    delete process.env.OIDC_CLIENT_ID;
    await expect(initiateDeviceAuth()).rejects.toThrow('OIDC_CLIENT_ID');
  });

  it('throws when OIDC_CLIENT_SECRET is not set', async () => {
    delete process.env.OIDC_CLIENT_SECRET;
    await expect(initiateDeviceAuth()).rejects.toThrow('OIDC_CLIENT_SECRET');
  });

  it('throws with status code on HTTP error from device auth endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse('Bad Request', false, 400),
    );
    await expect(initiateDeviceAuth()).rejects.toThrow('400');
  });
});

// ---------------------------------------------------------------------------
// pollForToken
// Signature: pollForToken(deviceCode, intervalSeconds, expiresIn)
// ---------------------------------------------------------------------------

describe('pollForToken', () => {
  let pollForToken: (
    deviceCode: string,
    intervalSeconds: number,
    expiresIn: number,
  ) => Promise<unknown>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();
    const mod = await import('./oidc.js');
    pollForToken = mod.pollForToken;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('POSTs device_code grant to the token endpoint', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(TOKEN_RESPONSE));

    const pollPromise = pollForToken('my-device-code', 0, 300);
    await vi.runAllTimersAsync();
    await pollPromise;

    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TOKEN_ENDPOINT);
    const body = opts.body?.toString() ?? '';
    expect(body).toContain(
      'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code',
    );
    expect(body).toContain('device_code=my-device-code');
    expect(body).toContain('client_id=test-client');
    expect(body).toContain('client_secret=test-secret');
  });

  it('resolves with token response on first successful poll', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(TOKEN_RESPONSE));

    const pollPromise = pollForToken('dc-123', 0, 300);
    await vi.runAllTimersAsync();
    const result = (await pollPromise) as typeof TOKEN_RESPONSE;

    expect(result.access_token).toBe('at-abc');
    expect(result.refresh_token).toBe('rt-xyz');
    expect(result.expires_in).toBe(3600);
    expect(result.token_type).toBe('Bearer');
  });

  it('keeps polling on authorization_pending until success', async () => {
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ error: 'authorization_pending' }, false, 400),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({ error: 'authorization_pending' }, false, 400),
      )
      .mockResolvedValueOnce(makeFetchResponse(TOKEN_RESPONSE));

    const pollPromise = pollForToken('dc-123', 0, 300);
    await vi.runAllTimersAsync();
    const result = (await pollPromise) as { access_token: string };

    expect(result.access_token).toBe('at-abc');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('increases poll interval on slow_down and eventually succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ error: 'slow_down' }, false, 400),
      )
      .mockResolvedValueOnce(makeFetchResponse(TOKEN_RESPONSE));

    const pollPromise = pollForToken('dc-123', 0, 300);
    await vi.runAllTimersAsync();
    const result = (await pollPromise) as { access_token: string };

    expect(result.access_token).toBe('at-abc');
  });

  it('throws on expired_token error', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ error: 'expired_token' }, false, 400),
    );

    const pollPromise = pollForToken('dc-123', 0, 300);
    const [settled] = await Promise.allSettled([
      expect(pollPromise).rejects.toThrow(/expired/i),
      vi.runAllTimersAsync(),
    ]);
    expect(settled.status).toBe('fulfilled');
  });

  it('throws on access_denied error', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ error: 'access_denied' }, false, 400),
    );

    const pollPromise = pollForToken('dc-123', 0, 300);
    const [settled] = await Promise.allSettled([
      expect(pollPromise).rejects.toThrow(/denied/i),
      vi.runAllTimersAsync(),
    ]);
    expect(settled.status).toBe('fulfilled');
  });

  it('throws on unrecognized error code', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ error: 'server_error' }, false, 500),
    );

    const pollPromise = pollForToken('dc-123', 0, 300);
    const [settled] = await Promise.allSettled([
      expect(pollPromise).rejects.toThrow(),
      vi.runAllTimersAsync(),
    ]);
    expect(settled.status).toBe('fulfilled');
  });

  it('throws when deadline is exceeded before first poll (expiresIn=0)', async () => {
    // With expiresIn=0 the while(Date.now() < deadline) condition is immediately
    // false so it throws without any fetch calls.
    const pollPromise = pollForToken('dc-123', 0, 0);
    const [settled] = await Promise.allSettled([
      expect(pollPromise).rejects.toThrow(/expired|deadline/i),
      vi.runAllTimersAsync(),
    ]);
    expect(settled.status).toBe('fulfilled');
  });

  it('throws when OIDC_ISSUER is not set', async () => {
    delete process.env.OIDC_ISSUER;
    const pollPromise = pollForToken('dc-123', 0, 300);
    const [settled] = await Promise.allSettled([
      expect(pollPromise).rejects.toThrow('OIDC_ISSUER'),
      vi.runAllTimersAsync(),
    ]);
    expect(settled.status).toBe('fulfilled');
  });
});

// ---------------------------------------------------------------------------
// refreshToken
// ---------------------------------------------------------------------------

describe('refreshToken', () => {
  let refreshToken: (storedRefreshToken: string) => Promise<unknown>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();
    const mod = await import('./oidc.js');
    refreshToken = mod.refreshToken;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('POSTs refresh_token grant to the token endpoint', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse(TOKEN_RESPONSE));

    await refreshToken('my-refresh-token');

    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TOKEN_ENDPOINT);
    const body = opts.body?.toString() ?? '';
    expect(body).toContain('grant_type=refresh_token');
    expect(body).toContain('refresh_token=my-refresh-token');
    expect(body).toContain('client_id=test-client');
    expect(body).toContain('client_secret=test-secret');
  });

  it('returns the new TokenResponse on success', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({
        access_token: 'new-at',
        refresh_token: 'new-rt',
        expires_in: 7200,
        token_type: 'Bearer',
      }),
    );

    const result = (await refreshToken('old-rt')) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };

    expect(result.access_token).toBe('new-at');
    expect(result.refresh_token).toBe('new-rt');
    expect(result.expires_in).toBe(7200);
  });

  it('throws with status code on HTTP error from token endpoint', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse('Unauthorized', false, 401),
    );
    await expect(refreshToken('old-rt')).rejects.toThrow('401');
  });

  it('throws when OIDC_ISSUER is not set', async () => {
    delete process.env.OIDC_ISSUER;
    await expect(refreshToken('rt')).rejects.toThrow('OIDC_ISSUER');
  });

  it('throws when OIDC_CLIENT_ID is not set', async () => {
    delete process.env.OIDC_CLIENT_ID;
    await expect(refreshToken('rt')).rejects.toThrow('OIDC_CLIENT_ID');
  });

  it('throws when OIDC_CLIENT_SECRET is not set', async () => {
    delete process.env.OIDC_CLIENT_SECRET;
    await expect(refreshToken('rt')).rejects.toThrow('OIDC_CLIENT_SECRET');
  });
});

// ---------------------------------------------------------------------------
// storeTokenForUser
// storeTokenForUser(slackUserId, TokenResponse) — TokenResponse is snake_case
// ---------------------------------------------------------------------------

describe('storeTokenForUser', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let storeTokenForUser: (slackUserId: string, tokens: any) => void;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    savedEnv = setupEnv();
    const mod = await import('./oidc.js');
    storeTokenForUser = mod.storeTokenForUser;
  });

  afterEach(() => {
    restoreEnv(savedEnv);
  });

  it('calls setUserToken with the slack_user_id', async () => {
    storeTokenForUser('U-STORE', TOKEN_RESPONSE);

    const db = await import('./db.js');
    const setUserTokenMock = db.setUserToken as ReturnType<typeof vi.fn>;
    expect(setUserTokenMock).toHaveBeenCalled();
    const [userId] = setUserTokenMock.mock.calls[0] as [string, unknown];
    expect(userId).toBe('U-STORE');
  });

  it('passes access_token to setUserToken', async () => {
    storeTokenForUser('U-STORE', TOKEN_RESPONSE);

    const db = await import('./db.js');
    const setUserTokenMock = db.setUserToken as ReturnType<typeof vi.fn>;
    const [, tokenArg] = setUserTokenMock.mock.calls[0] as [
      string,
      { access_token: string },
    ];
    expect(tokenArg.access_token).toBe(TOKEN_RESPONSE.access_token);
  });

  it('passes refresh_token to setUserToken', async () => {
    storeTokenForUser('U-STORE', TOKEN_RESPONSE);

    const db = await import('./db.js');
    const setUserTokenMock = db.setUserToken as ReturnType<typeof vi.fn>;
    const [, tokenArg] = setUserTokenMock.mock.calls[0] as [
      string,
      { refresh_token: string },
    ];
    expect(tokenArg.refresh_token).toBe(TOKEN_RESPONSE.refresh_token);
  });

  it('computes expires_at as ms timestamp from expires_in', async () => {
    const before = Date.now();
    storeTokenForUser('U-STORE', TOKEN_RESPONSE);
    const after = Date.now();

    const db = await import('./db.js');
    const setUserTokenMock = db.setUserToken as ReturnType<typeof vi.fn>;
    const [, tokenArg] = setUserTokenMock.mock.calls[0] as [
      string,
      { expires_at: number },
    ];
    const expectedMin = before + TOKEN_RESPONSE.expires_in * 1000;
    const expectedMax = after + TOKEN_RESPONSE.expires_in * 1000;
    expect(tokenArg.expires_at).toBeGreaterThanOrEqual(expectedMin);
    expect(tokenArg.expires_at).toBeLessThanOrEqual(expectedMax);
  });

  it('does not throw when id_token is absent from response', () => {
    const withoutId = { ...TOKEN_RESPONSE };
    delete (withoutId as Partial<typeof TOKEN_RESPONSE>).id_token;
    expect(() => storeTokenForUser('U-NOID', withoutId)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// getValidTokenForUser — shared setup helpers
// ---------------------------------------------------------------------------

function makeStoredToken(overrides: {
  access_token?: string;
  refresh_token?: string;
  expires_at: number;
  updated_at?: string;
  slack_user_id?: string;
}) {
  return {
    slack_user_id: overrides.slack_user_id ?? 'U-TEST',
    access_token: overrides.access_token ?? 'stored-at',
    refresh_token: overrides.refresh_token ?? 'stored-rt',
    expires_at: overrides.expires_at,
    keycloak_sub: null,
    email: null,
    updated_at: overrides.updated_at ?? new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// getValidTokenForUser — no stored token
// ---------------------------------------------------------------------------

describe('getValidTokenForUser — no stored token', () => {
  let getValidTokenForUser: (slackUserId: string) => Promise<string | null>;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    savedEnv = setupEnv();

    // getUserToken returns undefined — the default from the top-level vi.mock
    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;
  });

  afterEach(() => {
    restoreEnv(savedEnv);
  });

  it('returns null when no token is stored', async () => {
    const db = await import('./db.js');
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(undefined);

    const result = await getValidTokenForUser('U-NONE');
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// getValidTokenForUser — valid (non-expired) stored token
// ---------------------------------------------------------------------------

describe('getValidTokenForUser — valid cached token', () => {
  let getValidTokenForUser: (slackUserId: string) => Promise<string | null>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();

    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;

    // Token expires in 1 hour — well beyond EXPIRY_BUFFER_MS (30s)
    const db = await import('./db.js');
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(
      makeStoredToken({
        access_token: 'valid-at',
        expires_at: Date.now() + 3600 * 1000,
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('returns the stored access token without any network calls', async () => {
    const result = await getValidTokenForUser('U-VALID');
    expect(result).toBe('valid-at');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// getValidTokenForUser — expired token, successful refresh
// ---------------------------------------------------------------------------

describe('getValidTokenForUser — expired token auto-refreshes', () => {
  let getValidTokenForUser: (slackUserId: string) => Promise<string | null>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();

    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;

    // Token expired 10 minutes ago
    const db = await import('./db.js');
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(
      makeStoredToken({
        access_token: 'expired-at',
        refresh_token: 'valid-rt',
        expires_at: Date.now() - 600 * 1000,
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('refreshes and returns the new access token', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({
        access_token: 'refreshed-at',
        refresh_token: 'refreshed-rt',
        expires_in: 3600,
        token_type: 'Bearer',
      }),
    );

    const result = await getValidTokenForUser('U-EXPIRED');
    expect(result).toBe('refreshed-at');
  });

  it('stores the refreshed token via setUserToken', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({
        access_token: 'refreshed-at',
        refresh_token: 'refreshed-rt',
        expires_in: 3600,
        token_type: 'Bearer',
      }),
    );

    await getValidTokenForUser('U-EXPIRED');

    const db = await import('./db.js');
    const setUserTokenMock = db.setUserToken as ReturnType<typeof vi.fn>;
    expect(setUserTokenMock).toHaveBeenCalled();
    const [userId, tokenArg] = setUserTokenMock.mock.calls[0] as [
      string,
      { access_token: string },
    ];
    expect(userId).toBe('U-EXPIRED');
    expect(tokenArg.access_token).toBe('refreshed-at');
  });

  it('sends the stored refresh_token in the refresh request body', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({
        access_token: 'refreshed-at',
        refresh_token: 'new-rt',
        expires_in: 3600,
        token_type: 'Bearer',
      }),
    );

    await getValidTokenForUser('U-EXPIRED');

    const [, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = opts.body?.toString() ?? '';
    expect(body).toContain('refresh_token=valid-rt');
  });
});

// ---------------------------------------------------------------------------
// getValidTokenForUser — expired token, refresh fails → returns null
// ---------------------------------------------------------------------------

describe('getValidTokenForUser — expired token, refresh fails', () => {
  let getValidTokenForUser: (slackUserId: string) => Promise<string | null>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();

    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;

    const db = await import('./db.js');
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(
      makeStoredToken({
        access_token: 'expired-at',
        refresh_token: 'stale-rt',
        expires_at: Date.now() - 600 * 1000,
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('returns null when refresh returns HTTP 401', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse('Unauthorized', false, 401),
    );

    const result = await getValidTokenForUser('U-STALE');
    expect(result).toBeNull();
  });

  it('returns null when refresh throws a network error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    const result = await getValidTokenForUser('U-STALE');
    expect(result).toBeNull();
  });

  it('does not propagate the refresh error — resolves to null', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ error: 'invalid_grant' }, false, 400),
    );

    await expect(getValidTokenForUser('U-STALE')).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// getValidTokenForUser — 12-hour session window
// ---------------------------------------------------------------------------

describe('getValidTokenForUser — session window enforcement', () => {
  let getValidTokenForUser: (slackUserId: string) => Promise<string | null>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('returns null and deletes token when updated_at is older than 12 hours', async () => {
    const db = await import('./db.js');
    const thirteenHoursAgo = new Date(
      Date.now() - 13 * 60 * 60 * 1000,
    ).toISOString();
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(
      makeStoredToken({
        access_token: 'old-at',
        expires_at: Date.now() + 3600 * 1000, // access token still valid
        updated_at: thirteenHoursAgo,
      }),
    );

    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;

    const result = await getValidTokenForUser('U-OLD-SESSION');
    expect(result).toBeNull();
    expect(db.deleteUserToken).toHaveBeenCalledWith('U-OLD-SESSION');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns token when updated_at is within 12 hours', async () => {
    const db = await import('./db.js');
    const sixHoursAgo = new Date(
      Date.now() - 6 * 60 * 60 * 1000,
    ).toISOString();
    (db.getUserToken as ReturnType<typeof vi.fn>).mockReturnValue(
      makeStoredToken({
        access_token: 'fresh-at',
        expires_at: Date.now() + 3600 * 1000,
        updated_at: sixHoursAgo,
      }),
    );

    const mod = await import('./oidc.js');
    getValidTokenForUser = mod.getValidTokenForUser;

    const result = await getValidTokenForUser('U-RECENT');
    expect(result).toBe('fresh-at');
  });
});

// ---------------------------------------------------------------------------
// refreshAllExpiring — background token refresh
// ---------------------------------------------------------------------------

describe('refreshAllExpiring — background sweep', () => {
  let refreshAllExpiring: () => Promise<void>;
  let savedEnv: Record<string, string | undefined>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    savedEnv = setupEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  it('refreshes tokens expiring within 10 minutes', async () => {
    const db = await import('./db.js');
    const expiringToken = makeStoredToken({
      slack_user_id: 'U-EXPIRING',
      access_token: 'old-at',
      refresh_token: 'valid-rt',
      expires_at: Date.now() + 5 * 60 * 1000, // 5 min from now
    });
    (db.getAllUserTokens as ReturnType<typeof vi.fn>).mockReturnValue([
      expiringToken,
    ]);

    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({
        access_token: 'new-at',
        refresh_token: 'new-rt',
        expires_in: 300,
        token_type: 'Bearer',
      }),
    );

    const mod = await import('./oidc.js');
    refreshAllExpiring = mod.refreshAllExpiring;

    await refreshAllExpiring();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.setUserToken).toHaveBeenCalledWith(
      'U-EXPIRING',
      expect.objectContaining({ access_token: 'new-at' }),
    );
  });

  it('skips tokens that are not expiring soon', async () => {
    const db = await import('./db.js');
    const freshToken = makeStoredToken({
      slack_user_id: 'U-FRESH',
      expires_at: Date.now() + 30 * 60 * 1000, // 30 min from now
    });
    (db.getAllUserTokens as ReturnType<typeof vi.fn>).mockReturnValue([
      freshToken,
    ]);

    const mod = await import('./oidc.js');
    refreshAllExpiring = mod.refreshAllExpiring;

    await refreshAllExpiring();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deletes tokens past the 12-hour session window', async () => {
    const db = await import('./db.js');
    const oldToken = makeStoredToken({
      slack_user_id: 'U-OLD',
      expires_at: Date.now() + 3600 * 1000,
      updated_at: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
    });
    (db.getAllUserTokens as ReturnType<typeof vi.fn>).mockReturnValue([
      oldToken,
    ]);

    const mod = await import('./oidc.js');
    refreshAllExpiring = mod.refreshAllExpiring;

    await refreshAllExpiring();
    expect(db.deleteUserToken).toHaveBeenCalledWith('U-OLD');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('continues refreshing other tokens when one fails', async () => {
    const db = await import('./db.js');
    const failToken = makeStoredToken({
      slack_user_id: 'U-FAIL',
      refresh_token: 'bad-rt',
      expires_at: Date.now() + 2 * 60 * 1000,
    });
    const goodToken = makeStoredToken({
      slack_user_id: 'U-GOOD',
      refresh_token: 'good-rt',
      expires_at: Date.now() + 3 * 60 * 1000,
    });
    (db.getAllUserTokens as ReturnType<typeof vi.fn>).mockReturnValue([
      failToken,
      goodToken,
    ]);

    fetchMock
      .mockResolvedValueOnce(
        makeFetchResponse({ error: 'invalid_grant' }, false, 400),
      )
      .mockResolvedValueOnce(
        makeFetchResponse({
          access_token: 'refreshed-at',
          refresh_token: 'refreshed-rt',
          expires_in: 300,
          token_type: 'Bearer',
        }),
      );

    const mod = await import('./oidc.js');
    refreshAllExpiring = mod.refreshAllExpiring;

    await refreshAllExpiring();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(db.setUserToken).toHaveBeenCalledWith(
      'U-GOOD',
      expect.objectContaining({ access_token: 'refreshed-at' }),
    );
  });
});
