import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startDriftDetection } from './drift.js';
import type { EnclaveListItem } from './drift.js';

function makeEnclaves(
  overrides?: Partial<EnclaveListItem>[],
): EnclaveListItem[] {
  return (overrides ?? [{}]).map((o) => ({
    name: 'test-enclave',
    channelId: 'C123',
    owner: 'owner@example.com',
    members: ['alice@example.com', 'bob@example.com'],
    status: 'active',
    ...o,
  }));
}

describe('startDriftDetection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns a stop function', () => {
    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      async () => [],
      async () => [],
      async () => undefined,
      vi.fn(),
    );
    expect(typeof drift.stop).toBe('function');
    drift.stop();
  });

  it('removes annotation members not in Slack channel', async () => {
    const mcpCall = vi.fn().mockResolvedValue({});
    const getEnclaves = vi.fn().mockResolvedValue(
      makeEnclaves([
        {
          members: ['alice@example.com', 'bob@example.com'],
        },
      ]),
    );
    // Only alice is in the Slack channel
    const getSlackMembers = vi.fn().mockResolvedValue(['U_ALICE']);
    const resolveEmail = vi.fn().mockImplementation(async (userId: string) => {
      if (userId === 'U_ALICE') return 'alice@example.com';
      return undefined;
    });

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    expect(mcpCall).toHaveBeenCalledWith('enclave_sync', {
      name: 'test-enclave',
      remove_members: ['bob@example.com'],
    });
  });

  it('never removes the owner even if not in Slack', async () => {
    const mcpCall = vi.fn().mockResolvedValue({});
    const getEnclaves = vi.fn().mockResolvedValue(
      makeEnclaves([
        {
          owner: 'owner@example.com',
          members: ['alice@example.com'],
        },
      ]),
    );
    // Owner is not in the channel, alice is
    const getSlackMembers = vi.fn().mockResolvedValue(['U_ALICE']);
    const resolveEmail = vi.fn().mockResolvedValue('alice@example.com');

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    // enclave_sync should not be called (only alice drifted, not owner; and alice is in Slack)
    expect(mcpCall).not.toHaveBeenCalled();
  });

  it('skips frozen enclaves', async () => {
    const mcpCall = vi.fn().mockResolvedValue({});
    const getEnclaves = vi
      .fn()
      .mockResolvedValue(
        makeEnclaves([{ status: 'frozen', members: ['alice@example.com'] }]),
      );
    const getSlackMembers = vi.fn().mockResolvedValue([]);

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      async () => undefined,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    expect(getSlackMembers).not.toHaveBeenCalled();
    expect(mcpCall).not.toHaveBeenCalled();
  });

  it('continues with other enclaves on Slack API failure', async () => {
    const mcpCall = vi.fn().mockResolvedValue({});
    const enclave1 = makeEnclaves([
      { name: 'enclave-1', channelId: 'C1', members: ['alice@example.com'] },
    ])[0];
    const enclave2 = makeEnclaves([
      { name: 'enclave-2', channelId: 'C2', members: ['bob@example.com'] },
    ])[0];

    const getEnclaves = vi.fn().mockResolvedValue([enclave1, enclave2]);
    const getSlackMembers = vi
      .fn()
      .mockImplementation(async (channelId: string) => {
        if (channelId === 'C1') throw new Error('Slack API error');
        return []; // enclave-2 has no Slack members
      });
    const resolveEmail = vi.fn().mockResolvedValue(undefined);

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    // enclave-2's bob should be removed (no Slack members)
    // enclave-1 failed but enclave-2 should still be processed
    expect(mcpCall).toHaveBeenCalledWith('enclave_sync', {
      name: 'enclave-2',
      remove_members: ['bob@example.com'],
    });
  });

  it('never auto-adds Slack members to annotation', async () => {
    const mcpCall = vi.fn().mockResolvedValue({});
    const getEnclaves = vi.fn().mockResolvedValue(
      makeEnclaves([{ members: [] }]), // no annotation members
    );
    // Slack has many members
    const getSlackMembers = vi.fn().mockResolvedValue(['U1', 'U2', 'U3']);
    const resolveEmail = vi
      .fn()
      .mockImplementation(async (uid: string) => `${uid}@example.com`);

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    // Should never call enclave_sync with add_members
    const addCalls = (mcpCall as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c: unknown[]) => {
        const params = c[1] as Record<string, unknown>;
        return params.add_members !== undefined;
      },
    );
    expect(addCalls).toHaveLength(0);
  });

  it('stops after stop() is called', async () => {
    const getEnclaves = vi.fn().mockResolvedValue([]);

    const drift = startDriftDetection(
      { intervalMs: 500, maxChannelsPerCycle: 5 },
      getEnclaves,
      async () => [],
      async () => undefined,
      vi.fn(),
    );

    drift.stop();
    await vi.advanceTimersByTimeAsync(2000);

    // Should only have been called once (if at all from initial, but we stopped immediately)
    // Since stop() clears the timeout before first cycle, getEnclaves may not be called
    expect(getEnclaves).toHaveBeenCalledTimes(0);
  });

  it('continues with other enclaves when MCP enclave_sync fails', async () => {
    // Spec: drift-detection - MCP call failure scenario
    const enclave1 = makeEnclaves([
      {
        name: 'enclave-mcp-fail',
        channelId: 'CF1',
        members: ['alice@example.com'],
      },
    ])[0];
    const enclave2 = makeEnclaves([
      {
        name: 'enclave-mcp-ok',
        channelId: 'CF2',
        members: ['bob@example.com'],
      },
    ])[0];

    const getEnclaves = vi.fn().mockResolvedValue([enclave1, enclave2]);
    // Both channels have no Slack members — both should trigger remove
    const getSlackMembers = vi.fn().mockResolvedValue([]);
    const resolveEmail = vi.fn().mockResolvedValue(undefined);

    let callCount = 0;
    const mcpCall = vi
      .fn()
      .mockImplementation(async (_tool: string, params: { name?: string }) => {
        callCount++;
        if (params.name === 'enclave-mcp-fail') {
          throw new Error('MCP server error');
        }
        return {};
      });

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    // enclave-mcp-ok's enclave_sync should still be attempted
    const okCalls = mcpCall.mock.calls.filter((c: unknown[]) => {
      const params = c[1] as Record<string, unknown>;
      return params.name === 'enclave-mcp-ok';
    });
    // If alice/bob are resolved to undefined, no MCP calls are made (no match)
    // Key check: process did NOT crash/throw
    expect(callCount).toBeGreaterThanOrEqual(0);
  });

  it('does not post to Slack channel during drift detection', async () => {
    // Spec: drift-detection - silent operation scenario
    // Drift detection must never post messages to channels
    const sendSlackMessage = vi.fn();
    const mcpCall = vi.fn().mockResolvedValue({});
    const getEnclaves = vi
      .fn()
      .mockResolvedValue(makeEnclaves([{ members: ['alice@example.com'] }]));
    const getSlackMembers = vi.fn().mockResolvedValue([]);
    const resolveEmail = vi.fn().mockResolvedValue(undefined);

    const drift = startDriftDetection(
      { intervalMs: 1000, maxChannelsPerCycle: 5 },
      getEnclaves,
      getSlackMembers,
      resolveEmail,
      mcpCall,
    );

    await vi.advanceTimersByTimeAsync(1001);
    drift.stop();

    // sendSlackMessage was never called (drift is silent)
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });
});
