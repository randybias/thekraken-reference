/**
 * Slack channel for The Kraken.
 *
 * Dual message reception:
 *   1. Socket Mode (real-time, when it works)
 *   2. conversations.history API polling (reliable backbone, every 10s)
 *
 * Both paths feed through the same onMessage callback → storeMessage()
 * in SQLite. Deduplication happens naturally via INSERT OR IGNORE on
 * the message ID (slack-{ts}).
 *
 * Socket Mode is unreliable in production (silent disconnects, round-robin
 * delivery across zombie connections — see bolt-js#1151, #2113, #2496).
 * The API poller guarantees no messages are missed regardless of socket state.
 */
import { App, LogLevel } from '@slack/bolt';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';

export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  onReconnect?: () => void;
  knownChannelIds?: string[];
}

export interface SlackChannel {
  name: string;
  connect(): Promise<void>;
  sendMessage(
    channelId: string,
    text: string,
    threadTs?: string,
  ): Promise<void>;
  isConnected(): boolean;
  ownsJid(jid: string): boolean;
  setTyping(channelId: string, isTyping: boolean): Promise<void>;
  disconnect(): Promise<void>;
}

function jidFromChannelId(channelId: string): string {
  return channelId;
}

// API polling interval — reliable backbone for message reception
const POLL_INTERVAL_MS = 10_000; // 10 seconds

export function createSlackChannel(opts: SlackChannelOpts): SlackChannel {
  const secrets = readEnvFile(['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']);
  const botToken = process.env.SLACK_BOT_TOKEN || secrets.SLACK_BOT_TOKEN;
  const appToken = process.env.SLACK_APP_TOKEN || secrets.SLACK_APP_TOKEN;

  if (!botToken || !appToken) {
    throw new Error(
      'SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required. Set them in .env',
    );
  }

  const app = new App({
    token: botToken,
    socketMode: true,
    appToken,
    logLevel: LogLevel.WARN,
  });

  let connected = false;
  let botUserId: string | undefined;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  // Track channels for API polling
  const knownChannels = new Set<string>(opts.knownChannelIds || []);

  // Track last polled timestamp per channel (Slack ts format: seconds.microseconds)
  const lastPolledTs = new Map<string, string>();

  // --- Shared message processing ---

  async function resolveDisplayName(
    userId: string,
  ): Promise<string> {
    try {
      const info = await app.client.users.info({ user: userId });
      return (
        info.user?.profile?.display_name ||
        info.user?.real_name ||
        userId
      );
    } catch {
      return userId;
    }
  }

  function normalizeContent(text: string): string {
    if (botUserId) {
      return text.replace(
        new RegExp(`<@${botUserId}>`, 'g'),
        `@${process.env.ASSISTANT_NAME || 'Kraken'}`,
      );
    }
    return text;
  }

  async function processSlackMessage(
    channelId: string,
    msg: {
      ts: string;
      thread_ts?: string;
      text?: string;
      user?: string;
      bot_id?: string;
      subtype?: string;
    },
  ): Promise<void> {
    // Skip message subtypes (edits, joins, etc.) except bot_message
    if (msg.subtype && msg.subtype !== 'bot_message') return;
    if (!msg.text) return;

    // Only filter our OWN bot messages
    const isBotMessage = msg.user === botUserId;
    const jid = jidFromChannelId(channelId);

    knownChannels.add(channelId);
    if (msg.thread_ts) {
      activeThreads.set(msg.thread_ts, channelId);
    }

    const senderName =
      msg.user && msg.user !== botUserId
        ? await resolveDisplayName(msg.user)
        : msg.user || 'unknown';

    opts.onChatMetadata(
      jid,
      new Date(parseFloat(msg.ts) * 1000).toISOString(),
      undefined,
      'slack',
      channelId.startsWith('C'),
    );

    const newMessage: NewMessage = {
      id: `slack-${msg.ts}`,
      chat_jid: jid,
      sender: msg.user || msg.bot_id || 'unknown',
      sender_name: senderName,
      content: normalizeContent(msg.text),
      timestamp: new Date(parseFloat(msg.ts) * 1000).toISOString(),
      is_from_me: msg.user === botUserId,
      is_bot_message: isBotMessage,
      thread_ts: msg.thread_ts,
    };

    opts.onMessage(jid, newMessage);
  }

  // --- Socket Mode handler (real-time, best-effort) ---

  app.event('message', async ({ event }) => {
    const msg = event as {
      type: string;
      subtype?: string;
      text?: string;
      ts: string;
      thread_ts?: string;
      channel: string;
      user?: string;
      bot_id?: string;
    };
    await processSlackMessage(msg.channel, msg);
  });

  // --- API Poller (reliable backbone) ---

  async function pollChannel(channelId: string): Promise<number> {
    const oldest = lastPolledTs.get(channelId) || '0';
    try {
      const result = await app.client.conversations.history({
        channel: channelId,
        oldest,
        limit: 50,
        inclusive: false, // don't re-fetch the message at 'oldest'
      });

      const messages = result.messages || [];
      if (messages.length === 0) return 0;

      // Process oldest first
      let count = 0;
      for (const msg of [...messages].reverse()) {
        // Skip our own messages
        if (msg.user === botUserId) continue;
        await processSlackMessage(channelId, {
          ts: msg.ts as string,
          thread_ts: msg.thread_ts,
          text: msg.text,
          user: msg.user,
          bot_id: msg.bot_id,
          subtype: msg.subtype,
        });
        count++;
      }

      // Update cursor to the newest message ts
      const newestTs = messages[0].ts as string;
      lastPolledTs.set(channelId, newestTs);

      // Also check threads for replies we haven't seen
      for (const msg of messages) {
        if (msg.reply_count && (msg.reply_count as number) > 0) {
          await pollThread(channelId, msg.ts as string);
        }
      }

      return count;
    } catch (err) {
      // Rate limit or channel access error — log and skip
      logger.debug(
        { channelId, err },
        'API poll: failed to fetch channel history',
      );
      return 0;
    }
  }

  async function pollThread(
    channelId: string,
    threadTs: string,
  ): Promise<void> {
    const threadKey = `${channelId}:${threadTs}`;
    const oldest = lastPolledTs.get(threadKey) || threadTs;
    try {
      const result = await app.client.conversations.replies({
        channel: channelId,
        ts: threadTs,
        oldest,
        inclusive: false,
        limit: 50,
      });

      const replies = (result.messages || []).filter(
        (m) => m.ts !== threadTs, // skip parent
      );
      if (replies.length === 0) return;

      for (const msg of replies) {
        if (msg.user === botUserId) continue;
        await processSlackMessage(channelId, {
          ts: msg.ts as string,
          thread_ts: msg.thread_ts || threadTs,
          text: msg.text,
          user: msg.user,
          bot_id: msg.bot_id,
          subtype: (msg as { subtype?: string }).subtype,
        });
      }

      const newestReplyTs = replies[replies.length - 1].ts as string;
      lastPolledTs.set(threadKey, newestReplyTs);
    } catch {
      // Non-fatal — skip this thread
    }
  }

  async function pollAllChannels(): Promise<void> {
    for (const channelId of knownChannels) {
      const count = await pollChannel(channelId);
      if (count > 0) {
        logger.debug(
          { channelId, newMessages: count },
          'API poll: new messages found',
        );
      }
    }
  }

  // Track active threads for polling (thread_ts → channelId)
  const activeThreads = new Map<string, string>();

  async function bootstrapActiveThreads(): Promise<void> {
    // Scan recent channel history to discover threads with replies
    // This ensures we poll threads even after a pod restart
    const lookbackTs = ((Date.now() - 3600_000) / 1000).toFixed(6); // 1 hour
    for (const channelId of knownChannels) {
      try {
        const result = await app.client.conversations.history({
          channel: channelId,
          oldest: lookbackTs,
          limit: 50,
        });
        for (const msg of result.messages || []) {
          if (
            msg.reply_count &&
            (msg.reply_count as number) > 0 &&
            msg.ts
          ) {
            activeThreads.set(msg.ts as string, channelId);
          }
        }
      } catch {
        // Non-fatal
      }
    }
    if (activeThreads.size > 0) {
      logger.info(
        { threads: activeThreads.size },
        'Bootstrapped active threads for polling',
      );
    }
  }

  function startPoller(): void {
    // Initialize channel cursors — start from 5 minutes ago to catch
    // recent messages that might have been missed during restart
    const recentTs = ((Date.now() - 300_000) / 1000).toFixed(6);
    for (const channelId of knownChannels) {
      if (!lastPolledTs.has(channelId)) {
        lastPolledTs.set(channelId, recentTs);
      }
    }

    // Bootstrap active threads from recent history
    bootstrapActiveThreads().catch(() => {});

    pollTimer = setInterval(() => {
      pollAllChannels()
        .then(() => pollActiveThreads())
        .catch((err) =>
          logger.warn({ err }, 'API poll cycle failed'),
        );
    }, POLL_INTERVAL_MS);

    logger.info(
      {
        channels: knownChannels.size,
        intervalSec: POLL_INTERVAL_MS / 1000,
      },
      'API message poller started',
    );
  }

  async function pollActiveThreads(): Promise<void> {
    for (const [threadTs, channelId] of activeThreads) {
      await pollThread(channelId, threadTs);
    }
  }

  // --- Public interface ---

  return {
    name: 'slack',

    ownsJid(_jid: string): boolean {
      return true;
    },

    async connect() {
      // Extend Socket Mode ping timeouts (best-effort, helps when it works)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const recv = (app as any).receiver;
      if (recv?.client) {
        recv.client.clientPingTimeout = 30000;
        recv.client.serverPingTimeout = 60000;
      }

      await app.start();
      connected = true;

      try {
        const auth = await app.client.auth.test();
        botUserId = auth.user_id as string;
        logger.info({ botUserId }, 'Slack connected');
      } catch (err) {
        logger.warn({ err }, 'Could not resolve bot user ID');
      }

      // Start the API poller — reliable backbone regardless of socket state
      startPoller();
    },

    async sendMessage(channelId: string, text: string, threadTs?: string) {
      await app.client.chat.postMessage({
        channel: channelId,
        text,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
      // Track threads we've replied to for polling
      if (threadTs) {
        activeThreads.set(threadTs, channelId);
      }
    },

    isConnected() {
      return connected;
    },

    async setTyping(_channelId: string, _isTyping: boolean) {
      // Slack does not expose a public typing indicator API for bots.
    },

    async disconnect() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      await app.stop();
      connected = false;
      logger.info('Slack disconnected');
    },
  };
}
