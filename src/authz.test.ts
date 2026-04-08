import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  checkAccess,
  classifyOperation,
  invalidateAuthzCache,
  getAuthzCache,
  extractEmailFromToken,
} from './authz.js';

// Helper to create a mock MCP call
function makeMcpCall(
  info: Record<string, unknown> | null,
  shouldThrow = false,
) {
  return vi.fn().mockImplementation(async (_tool: string, _params: unknown) => {
    if (shouldThrow) throw new Error('MCP call failed');
    if (info === null) throw new Error('not an enclave');
    return info;
  });
}

const ACTIVE_ENCLAVE = {
  name: 'test-enclave',
  owner: 'owner@example.com',
  members: ['alice@example.com', 'bob@example.com'],
  mode: 'rwxrwx---',
  status: 'active',
};

const FROZEN_ENCLAVE = {
  ...ACTIVE_ENCLAVE,
  status: 'frozen',
};

const OPEN_RUN_ENCLAVE = {
  ...ACTIVE_ENCLAVE,
  mode: 'rwxrwxr-x',
};

const READONLY_MEMBER_ENCLAVE = {
  ...ACTIVE_ENCLAVE,
  mode: 'rwxr----x',
};

describe('checkAccess', () => {
  beforeEach(() => {
    // Clear the authz cache between tests
    invalidateAuthzCache('test-enclave');
  });

  it('allows owner regardless of mode bits', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE);
    const result = await checkAccess(
      'owner@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(true);
    expect(result.role).toBe('owner');
  });

  it('allows member with execute bit set', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE); // rwxrwx---
    const result = await checkAccess(
      'alice@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(true);
    expect(result.role).toBe('member');
  });

  it('denies visitor when visitor bits are empty', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE); // rwxrwx--- (visitor has no access)
    const result = await checkAccess(
      'stranger@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(false);
    expect(result.role).toBe('visitor');
    // Message should use visitor/visiting language (not POSIX jargon)
    expect(result.reason).toMatch(/visit/i);
    expect(result.reason).not.toMatch(
      /POSIX|mode bits|rwx|namespace|Kubernetes/i,
    );
  });

  it('allows visitor with execute bit in others', async () => {
    const mcpCall = makeMcpCall(OPEN_RUN_ENCLAVE); // rwxrwxr-x
    const result = await checkAccess(
      'stranger@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(true);
    expect(result.role).toBe('visitor');
  });

  it('denies member write when member write bit not set', async () => {
    const mcpCall = makeMcpCall(READONLY_MEMBER_ENCLAVE); // rwxr----x
    const result = await checkAccess(
      'alice@example.com',
      'test-enclave',
      'write',
      mcpCall,
    );
    expect(result.allowed).toBe(false);
    expect(result.role).toBe('member');
    expect(result.reason).not.toMatch(/POSIX|mode bits|rwx|namespace/i);
  });

  it('denies non-owner execute on frozen enclave', async () => {
    const mcpCall = makeMcpCall(FROZEN_ENCLAVE);
    const result = await checkAccess(
      'alice@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('frozen');
  });

  it('allows owner execute on frozen enclave', async () => {
    const mcpCall = makeMcpCall(FROZEN_ENCLAVE);
    const result = await checkAccess(
      'owner@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(true);
  });

  it('allows any user when channel is not an enclave (backward compat)', async () => {
    const mcpCall = makeMcpCall(null, true);
    const result = await checkAccess(
      'anyone@example.com',
      'non-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(true);
    expect(result.role).toBe('visitor');
  });

  it('caches enclave_info results', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE);
    await checkAccess('alice@example.com', 'test-enclave', 'read', mcpCall);
    await checkAccess('bob@example.com', 'test-enclave', 'read', mcpCall);
    // Second call should use cache
    expect(mcpCall).toHaveBeenCalledTimes(1);
  });

  it('invalidates cache', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE);
    await checkAccess('alice@example.com', 'test-enclave', 'read', mcpCall);
    invalidateAuthzCache('test-enclave');
    await checkAccess('alice@example.com', 'test-enclave', 'read', mcpCall);
    expect(mcpCall).toHaveBeenCalledTimes(2);
  });

  it('denial message uses only approved vocabulary', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE);
    const result = await checkAccess(
      'stranger@example.com',
      'test-enclave',
      'execute',
      mcpCall,
    );
    expect(result.allowed).toBe(false);
    // Should not contain jargon
    expect(result.reason).not.toMatch(
      /POSIX|mode bits|rwx|annotations?|Kubernetes|namespace/i,
    );
    // Should suggest a remedy
    expect(result.reason).toMatch(/owner|member|ask/i);
  });
});

describe('classifyOperation', () => {
  it('classifies run/trigger as execute', () => {
    expect(classifyOperation('run the pipeline')).toBe('execute');
    expect(classifyOperation('trigger the job')).toBe('execute');
    expect(classifyOperation('execute this')).toBe('execute');
    expect(classifyOperation('start the workflow')).toBe('execute');
  });

  it('classifies deploy/create as write', () => {
    expect(classifyOperation('deploy my tentacle')).toBe('write');
    expect(classifyOperation('create a new workflow')).toBe('write');
    expect(classifyOperation('update the config')).toBe('write');
    expect(classifyOperation('delete the tentacle')).toBe('write');
  });

  it('classifies list/show/status as read', () => {
    expect(classifyOperation('list my tentacles')).toBe('read');
    expect(classifyOperation('show me the status')).toBe('read');
    expect(classifyOperation('what tentacles are running?')).toBe('read');
    expect(classifyOperation('get the logs')).toBe('read');
  });

  it('defaults to read for ambiguous messages', () => {
    expect(classifyOperation('hello!')).toBe('read');
    expect(classifyOperation('please')).toBe('read');
  });
});

describe('extractEmailFromToken', () => {
  it('extracts email from JWT payload', () => {
    const payload = { email: 'user@example.com', sub: '123' };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const token = `header.${encoded}.signature`;
    expect(extractEmailFromToken(token)).toBe('user@example.com');
  });

  it('returns undefined for invalid JWT', () => {
    expect(extractEmailFromToken('not-a-jwt')).toBeUndefined();
  });

  it('returns undefined for JWT without email claim', () => {
    const payload = { sub: '123' };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const token = `header.${encoded}.signature`;
    expect(extractEmailFromToken(token)).toBeUndefined();
  });
});

describe('getAuthzCache', () => {
  beforeEach(() => {
    invalidateAuthzCache('cache-test');
  });

  it('returns undefined for uncached enclave', () => {
    expect(getAuthzCache('cache-test')).toBeUndefined();
  });

  it('returns cached entry after checkAccess', async () => {
    const mcpCall = makeMcpCall(ACTIVE_ENCLAVE);
    await checkAccess('alice@example.com', 'cache-test', 'read', mcpCall);
    // Note: uses 'test-enclave' name from ACTIVE_ENCLAVE, not 'cache-test'
    // because mcpCall returns ACTIVE_ENCLAVE with name 'test-enclave'
    const cached = getAuthzCache('test-enclave');
    expect(cached).toBeDefined();
    expect(cached?.info.owner).toBe('owner@example.com');
  });
});
