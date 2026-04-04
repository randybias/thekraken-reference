import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock @slack/bolt before importing the module under test.
// App must be a real class (constructor) because slack.ts does `new App(...)`.
const mockPostMessage = vi.fn().mockResolvedValue({ ok: true });
const mockUsersInfo = vi.fn().mockResolvedValue({
  user: { profile: { display_name: 'Test User' }, real_name: 'Test User' },
});
const mockAuthTest = vi.fn().mockResolvedValue({ user_id: 'U_BOT' });
const mockAppStart = vi.fn().mockResolvedValue(undefined);
const mockAppStop = vi.fn().mockResolvedValue(undefined);

// Message handler registry — populated when app.event('message') is called
let registeredMessageHandler: ((ctx: object) => Promise<void>) | null = null;

vi.mock('@slack/bolt', () => {
  class MockApp {
    client = {
      chat: { postMessage: mockPostMessage },
      users: { info: mockUsersInfo },
      auth: { test: mockAuthTest },
    };
    event(eventName: string, handler: (ctx: object) => Promise<void>) {
      if (eventName === 'message') {
        registeredMessageHandler = handler;
      }
    }
    start = mockAppStart;
    stop = mockAppStop;
  }
  return {
    LogLevel: { WARN: 'WARN' },
    App: MockApp,
  };
});

// Mock env file reading — return fixed tokens
vi.mock('../env.js', () => ({
  readEnvFile: vi.fn(() => ({
    SLACK_BOT_TOKEN: 'xoxb-test',
    SLACK_APP_TOKEN: 'xapp-test',
  })),
}));

// Mock logger
vi.mock('../logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock db.js — storeOutboundMessage is called by sendMessage
vi.mock('../db.js', () => ({
  storeOutboundMessage: vi.fn(),
}));

import { createSlackChannel } from './slack.js';
import type { NewMessage } from '../types.js';

// Helper: build a fake Slack message event payload
function makeSlackMsg(overrides: {
  text?: string;
  ts?: string;
  thread_ts?: string;
  channel?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
}) {
  return {
    type: 'message',
    text: overrides.text ?? 'hello',
    ts: overrides.ts ?? '1700000000.000100',
    thread_ts: overrides.thread_ts,
    channel: overrides.channel ?? 'C01234ABCDE',
    user: overrides.user ?? 'U_HUMAN',
    bot_id: overrides.bot_id,
    subtype: overrides.subtype,
  };
}

// Helper: fire the registered message handler with a fake payload
async function fireMessage(
  msg: object,
  clientOverrides?: Partial<{
    users: { info: ReturnType<typeof vi.fn> };
  }>,
) {
  if (!registeredMessageHandler)
    throw new Error('No message handler registered');
  const client = clientOverrides
    ? { ...{ users: { info: mockUsersInfo } }, ...clientOverrides }
    : { users: { info: mockUsersInfo } };
  await registeredMessageHandler({ event: msg, client });
}

beforeEach(() => {
  vi.clearAllMocks();
  registeredMessageHandler = null;
  // Use socket mode so tests don't need a signing secret
  process.env.SLACK_MODE = 'socket';
  // Reset environment tokens so missing-token test can override
  delete process.env.SLACK_BOT_TOKEN;
  delete process.env.SLACK_APP_TOKEN;
});

// --- createSlackChannel factory ---

describe('createSlackChannel', () => {
  it('throws if tokens are missing', async () => {
    const { readEnvFile } = await import('../env.js');
    vi.mocked(readEnvFile).mockReturnValueOnce({});

    expect(() =>
      createSlackChannel({ onMessage: vi.fn(), onChatMetadata: vi.fn() }),
    ).toThrow('SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required');
  });

  it('creates a channel with name "slack"', () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    expect(ch.name).toBe('slack');
  });

  it('isConnected returns false before connect()', () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    expect(ch.isConnected()).toBe(false);
  });

  it('isConnected returns true after connect()', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    await ch.connect();
    expect(ch.isConnected()).toBe(true);
  });

  it('isConnected returns false after disconnect()', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    await ch.connect();
    await ch.disconnect();
    expect(ch.isConnected()).toBe(false);
  });
});

// --- ownsJid ---

describe('ownsJid', () => {
  it('returns true for any JID (Slack-only bot)', () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    expect(ch.ownsJid('C01234ABCDE')).toBe(true);
    expect(ch.ownsJid('D09876XYZ')).toBe(true);
    expect(ch.ownsJid('anything')).toBe(true);
  });
});

// --- sendMessage ---

describe('sendMessage', () => {
  it('calls chat.postMessage with channel and text', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    await ch.sendMessage('C01234ABCDE', 'Hello there');

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C01234ABCDE',
        text: 'Hello there',
      }),
    );
  });

  it('includes thread_ts when provided', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    await ch.sendMessage('C01234ABCDE', 'Reply in thread', '1700000000.000200');

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        thread_ts: '1700000000.000200',
      }),
    );
  });

  it('does NOT include thread_ts when omitted', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    await ch.sendMessage('C01234ABCDE', 'Top-level message');

    const call = mockPostMessage.mock.calls[0][0];
    expect(call).not.toHaveProperty('thread_ts');
  });
});

// --- Inbound message handling ---

describe('inbound message — onMessage delivery', () => {
  it('delivers message to onMessage with correct fields', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(
      makeSlackMsg({
        text: 'Hi',
        channel: 'C01234ABCDE',
        ts: '1700000001.000100',
        user: 'U_HUMAN',
      }),
    );

    expect(onMessage).toHaveBeenCalledTimes(1);
    const [jid, msg] = onMessage.mock.calls[0] as [string, NewMessage];
    expect(jid).toBe('C01234ABCDE');
    expect(msg.content).toBe('Hi');
    expect(msg.chat_jid).toBe('C01234ABCDE');
    expect(msg.sender).toBe('U_HUMAN');
    expect(msg.id).toMatch(/^slack-/);
  });

  it('delivers thread_ts from the Slack message', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(
      makeSlackMsg({
        thread_ts: '1700000000.000050',
        ts: '1700000001.000100',
      }),
    );

    const msg: NewMessage = onMessage.mock.calls[0][1];
    expect(msg.thread_ts).toBe('1700000000.000050');
  });

  it('delivers undefined thread_ts for top-level messages', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(makeSlackMsg({ ts: '1700000001.000200' }));

    const msg: NewMessage = onMessage.mock.calls[0][1];
    expect(msg.thread_ts).toBeUndefined();
  });

  it('marks our own bot messages as bot messages', async () => {
    const onMessage = vi.fn();
    const ch = createSlackChannel({ onMessage, onChatMetadata: vi.fn() });
    await ch.connect(); // sets botUserId to 'U_BOT' via mockAuthTest

    // Message from our own bot user ID (U_BOT from mockAuthTest)
    await fireMessage(makeSlackMsg({ user: 'U_BOT' }));

    const msg: NewMessage = onMessage.mock.calls[0][1];
    expect(msg.is_bot_message).toBe(true);
  });

  it('does NOT mark other bots as bot messages', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    // Message from a different bot — should NOT be filtered
    await fireMessage(makeSlackMsg({ bot_id: 'B01234', user: 'U_OTHER' }));

    const msg: NewMessage = onMessage.mock.calls[0][1];
    expect(msg.is_bot_message).toBe(false);
  });

  it('marks non-bot messages correctly', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(makeSlackMsg({ user: 'U_HUMAN', bot_id: undefined }));

    const msg: NewMessage = onMessage.mock.calls[0][1];
    expect(msg.is_bot_message).toBe(false);
  });
});

// --- Filtering ---

describe('inbound message — filtering', () => {
  it('skips messages with a subtype (message_changed, etc.)', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(makeSlackMsg({ subtype: 'message_changed' }));

    expect(onMessage).not.toHaveBeenCalled();
  });

  it('skips messages with no text', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(makeSlackMsg({ text: '' }));

    expect(onMessage).not.toHaveBeenCalled();
  });
});

// --- Thread isolation: two threads in same channel ---

describe('thread isolation', () => {
  it('two messages in same channel but different threads both delivered', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(
      makeSlackMsg({
        channel: 'C01234ABCDE',
        ts: '1700000001.000100',
        thread_ts: 'thread-A',
        text: 'Thread A message',
      }),
    );
    await fireMessage(
      makeSlackMsg({
        channel: 'C01234ABCDE',
        ts: '1700000001.000200',
        thread_ts: 'thread-B',
        text: 'Thread B message',
      }),
    );

    expect(onMessage).toHaveBeenCalledTimes(2);
    const [, msgA] = onMessage.mock.calls[0] as [string, NewMessage];
    const [, msgB] = onMessage.mock.calls[1] as [string, NewMessage];
    expect(msgA.thread_ts).toBe('thread-A');
    expect(msgB.thread_ts).toBe('thread-B');
    expect(msgA.content).toBe('Thread A message');
    expect(msgB.content).toBe('Thread B message');
  });

  it('top-level and threaded messages in same channel both delivered', async () => {
    const onMessage = vi.fn();
    createSlackChannel({ onMessage, onChatMetadata: vi.fn() });

    await fireMessage(
      makeSlackMsg({
        channel: 'C01234ABCDE',
        ts: '1700000001.000100',
        thread_ts: undefined,
        text: 'Top-level',
      }),
    );
    await fireMessage(
      makeSlackMsg({
        channel: 'C01234ABCDE',
        ts: '1700000001.000200',
        thread_ts: 'thread-A',
        text: 'In thread',
      }),
    );

    const [, topMsg] = onMessage.mock.calls[0] as [string, NewMessage];
    const [, threadMsg] = onMessage.mock.calls[1] as [string, NewMessage];
    expect(topMsg.thread_ts).toBeUndefined();
    expect(threadMsg.thread_ts).toBe('thread-A');
  });
});

// --- onChatMetadata ---

describe('onChatMetadata', () => {
  it('fires onChatMetadata with isGroup=true for C* channels', async () => {
    const onChatMetadata = vi.fn();
    createSlackChannel({ onMessage: vi.fn(), onChatMetadata });

    await fireMessage(makeSlackMsg({ channel: 'C01234ABCDE' }));

    expect(onChatMetadata).toHaveBeenCalledWith(
      'C01234ABCDE',
      expect.any(String), // ISO timestamp
      undefined,
      'slack',
      true,
    );
  });

  it('fires onChatMetadata with isGroup=false for D* DM channels', async () => {
    const onChatMetadata = vi.fn();
    createSlackChannel({ onMessage: vi.fn(), onChatMetadata });

    await fireMessage(makeSlackMsg({ channel: 'D09876XYZ' }));

    expect(onChatMetadata).toHaveBeenCalledWith(
      'D09876XYZ',
      expect.any(String),
      undefined,
      'slack',
      false,
    );
  });
});

// --- setTyping ---

describe('setTyping', () => {
  it('is a no-op (Slack does not support bot typing indicators)', async () => {
    const ch = createSlackChannel({
      onMessage: vi.fn(),
      onChatMetadata: vi.fn(),
    });
    // Should not throw
    await expect(ch.setTyping('C01234ABCDE', true)).resolves.toBeUndefined();
  });
});
