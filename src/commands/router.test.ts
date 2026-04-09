import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleCommand, extractSlackUserIds } from './router.js';
import type { CommandContext } from './router.js';

function makeCtx(overrides?: Partial<CommandContext>): CommandContext {
  return {
    chatJid: 'C123',
    threadTs: undefined,
    senderEmail: 'owner@example.com',
    senderSlackId: 'U_OWNER',
    enclaveName: 'test-enclave',
    mcpCall: vi.fn().mockResolvedValue({
      owner: 'owner@example.com',
      members: ['alice@example.com'],
      mode: 'rwxrwx---',
      status: 'active',
    }),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    resolveEmail: vi.fn().mockResolvedValue('alice@example.com'),
    invalidateCache: vi.fn(),
    ...overrides,
  };
}

describe('handleCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('non-command messages', () => {
    it('returns false for regular messages', async () => {
      const ctx = makeCtx();
      const result = await handleCommand('deploy my tentacle', ctx);
      expect(result).toBe(false);
      expect(ctx.sendMessage).not.toHaveBeenCalled();
    });

    it('returns false for messages without @kraken prefix', async () => {
      const ctx = makeCtx();
      const result = await handleCommand('what is up?', ctx);
      expect(result).toBe(false);
    });
  });

  describe('@kraken whoami', () => {
    it('handles whoami command', async () => {
      const ctx = makeCtx();
      const result = await handleCommand('<@U_BOT> whoami', ctx);
      expect(result).toBe(true);
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining('owner'),
      );
    });

    it('handles @kraken whoami text format', async () => {
      const ctx = makeCtx();
      const result = await handleCommand('@kraken whoami', ctx);
      expect(result).toBe(true);
    });
  });

  describe('@kraken members', () => {
    it('handles members command', async () => {
      const ctx = makeCtx();
      const result = await handleCommand('<@U_BOT> members', ctx);
      expect(result).toBe(true);
      expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_info', {
        name: 'test-enclave',
      });
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining('owner@example.com'),
      );
    });
  });

  describe('@kraken add', () => {
    it('adds a member when sender is owner', async () => {
      const ctx = makeCtx({
        mcpCall: vi
          .fn()
          .mockResolvedValueOnce({
            owner: 'owner@example.com',
            members: [],
            mode: 'rwxrwx---',
            status: 'active',
          })
          .mockResolvedValueOnce({}), // enclave_sync response
      });
      const result = await handleCommand(
        '<@U_BOT> add <@U_ALICE> as member',
        ctx,
      );
      expect(result).toBe(true);
      expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: 'test-enclave',
        add_members: ['alice@example.com'],
      });
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining('added'),
      );
    });

    it('denies add when sender is not owner', async () => {
      const ctx = makeCtx({
        senderEmail: 'alice@example.com',
      });
      const result = await handleCommand(
        '<@U_BOT> add <@U_BOB> as member',
        ctx,
      );
      expect(result).toBe(true);
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining('owner'),
      );
      // enclave_sync should not be called
      const calls = (ctx.mcpCall as ReturnType<typeof vi.fn>).mock.calls;
      expect(
        calls.every((c: unknown[]) => (c[0] as string) !== 'enclave_sync'),
      ).toBe(true);
    });
  });

  describe('@kraken remove', () => {
    it('removes a member when sender is owner', async () => {
      const ctx = makeCtx({
        mcpCall: vi
          .fn()
          .mockResolvedValueOnce({
            owner: 'owner@example.com',
            members: ['alice@example.com'],
            mode: 'rwxrwx---',
            status: 'active',
          })
          .mockResolvedValueOnce({ transfer_count: 0 }), // enclave_sync response
      });
      const result = await handleCommand('<@U_BOT> remove <@U_ALICE>', ctx);
      expect(result).toBe(true);
      expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: 'test-enclave',
        remove_members: ['alice@example.com'],
      });
    });

    it('prevents removing the owner', async () => {
      const ctx = makeCtx({
        resolveEmail: vi.fn().mockResolvedValue('owner@example.com'),
      });
      const result = await handleCommand('<@U_BOT> remove <@U_OWNER>', ctx);
      expect(result).toBe(true);
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining("can't be removed"),
      );
    });
  });

  describe('@kraken set mode', () => {
    it('handles set mode command with preset', async () => {
      const ctx = makeCtx({
        mcpCall: vi
          .fn()
          .mockResolvedValueOnce({ owner: 'owner@example.com' })
          .mockResolvedValueOnce({}),
      });
      const result = await handleCommand('<@U_BOT> set mode team', ctx);
      expect(result).toBe(true);
      expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: 'test-enclave',
        new_mode: 'rwxrwx---',
      });
    });

    it('denies set mode when not owner', async () => {
      const ctx = makeCtx({
        senderEmail: 'alice@example.com',
      });
      const result = await handleCommand('<@U_BOT> set mode private', ctx);
      expect(result).toBe(true);
      expect(ctx.sendMessage).toHaveBeenCalledWith(
        expect.stringContaining('owner'),
      );
    });
  });
});

describe('extractSlackUserIds', () => {
  it('extracts single user ID', () => {
    expect(extractSlackUserIds('<@U12345>')).toEqual(['U12345']);
  });

  it('extracts multiple user IDs', () => {
    expect(extractSlackUserIds('<@U111> and <@U222>')).toEqual([
      'U111',
      'U222',
    ]);
  });

  it('returns empty array for no mentions', () => {
    expect(extractSlackUserIds('no mentions here')).toEqual([]);
  });
});

// Spec: owner-commands - natural language variations
describe('natural language command recognition', () => {
  it('recognizes "add @user to this enclave" phrasing', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({
          owner: 'owner@example.com',
          members: [],
          mode: 'rwxrwx---',
          status: 'active',
        })
        .mockResolvedValueOnce({}),
    });
    const result = await handleCommand(
      '<@U_BOT> add <@U_ALICE> to this enclave',
      ctx,
    );
    expect(result).toBe(true);
    expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_sync', {
      name: 'test-enclave',
      add_members: ['alice@example.com'],
    });
  });

  it('recognizes "make @user a member" phrasing', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({
          owner: 'owner@example.com',
          members: [],
          mode: 'rwxrwx---',
          status: 'active',
        })
        .mockResolvedValueOnce({}),
    });
    const result = await handleCommand(
      '<@U_BOT> make <@U_ALICE> a member',
      ctx,
    );
    expect(result).toBe(true);
    expect(ctx.mcpCall).toHaveBeenCalledWith('enclave_sync', {
      name: 'test-enclave',
      add_members: ['alice@example.com'],
    });
  });

  it('recognizes "list members" phrasing for members command', async () => {
    const ctx = makeCtx();
    const result = await handleCommand('<@U_BOT> list members', ctx);
    expect(result).toBe(true);
    expect(ctx.sendMessage).toHaveBeenCalled();
  });

  it('recognizes "who is in this enclave" phrasing', async () => {
    const ctx = makeCtx();
    const result = await handleCommand("<@U_BOT> who's in this enclave", ctx);
    expect(result).toBe(true);
    expect(ctx.sendMessage).toHaveBeenCalled();
  });
});

// Spec: owner-commands - jargon-free responses
describe('command responses use plain language', () => {
  const JARGON_PATTERN =
    /POSIX|mode bits|rwx|annotations?|Kubernetes|namespace/i;

  it('add member response does not contain jargon', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({
          owner: 'owner@example.com',
          members: [],
          mode: 'rwxrwx---',
          status: 'active',
        })
        .mockResolvedValueOnce({}),
    });
    await handleCommand('<@U_BOT> add <@U_ALICE> as member', ctx);
    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as string;
    if (msg) expect(msg).not.toMatch(JARGON_PATTERN);
  });

  it('remove member response does not contain jargon', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({
          owner: 'owner@example.com',
          members: ['alice@example.com'],
          mode: 'rwxrwx---',
          status: 'active',
        })
        .mockResolvedValueOnce({ transfer_count: 0 }),
    });
    await handleCommand('<@U_BOT> remove <@U_ALICE>', ctx);
    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as string;
    if (msg) expect(msg).not.toMatch(JARGON_PATTERN);
  });

  it('set mode response does not contain jargon', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({ owner: 'owner@example.com' })
        .mockResolvedValueOnce({}),
    });
    await handleCommand('<@U_BOT> set mode private', ctx);
    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as string;
    if (msg) expect(msg).not.toMatch(JARGON_PATTERN);
  });

  it('permission denied responses do not contain jargon', async () => {
    const ctx = makeCtx({ senderEmail: 'alice@example.com' });
    await handleCommand('<@U_BOT> add <@U_BOB> as member', ctx);
    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as string;
    if (msg) expect(msg).not.toMatch(JARGON_PATTERN);
  });
});

// Spec: prompt/template commands are recognized by router
describe('prompt and template command routing', () => {
  it('recognizes "show prompts" (no args)', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ workflows: [] }),
    });
    const result = await handleCommand('<@U_BOT> show prompts', ctx);
    expect(result).toBe(true);
  });

  it('recognizes "show prompts my-wf"', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ prompts: [], templates: [] }),
    });
    const result = await handleCommand('<@U_BOT> show prompts my-wf', ctx);
    expect(result).toBe(true);
  });

  it('recognizes "show prompt my-wf analysis-prompt"', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ prompts: [], templates: [] }),
    });
    const result = await handleCommand(
      '<@U_BOT> show prompt my-wf analysis-prompt',
      ctx,
    );
    expect(result).toBe(true);
  });

  it('recognizes "show templates"', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ workflows: [] }),
    });
    const result = await handleCommand('<@U_BOT> show templates', ctx);
    expect(result).toBe(true);
  });

  it('recognizes "show template my-wf report-template"', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ templates: [] }),
    });
    const result = await handleCommand(
      '<@U_BOT> show template my-wf report-template',
      ctx,
    );
    expect(result).toBe(true);
  });

  it('recognizes @kraken text prefix for prompt commands', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ workflows: [] }),
    });
    const result = await handleCommand('@kraken show prompts', ctx);
    expect(result).toBe(true);
  });
});
