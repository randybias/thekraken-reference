/**
 * Slack Socket Mode channel for The Kraken.
 *
 * Uses @slack/bolt in Socket Mode — no public ingress required.
 * All inbound messages and group metadata are delivered via the WebSocket
 * connection. Outbound messages use the Bolt client's chat.postMessage.
 */
import { App, LogLevel } from '@slack/bolt';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';

export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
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
  // Slack channel IDs are used directly as JIDs (e.g. C01234ABCDE, D01234ABCDE)
  return channelId;
}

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
  // Track bot user ID so we can filter self-messages
  let botUserId: string | undefined;

  // Register message handler using app.event to bypass Bolt's built-in bot
  // message filtering (app.message() silently drops messages with bot_id)
  app.event('message', async ({ event, client }) => {
    const message = event;
    // @slack/bolt types message as a union; narrow to subtype with text
    const msg = message as {
      type: string;
      subtype?: string;
      text?: string;
      ts: string;
      thread_ts?: string;
      channel: string;
      user?: string;
      bot_id?: string;
      username?: string;
    };

    // Skip message_changed/deleted subtypes (but allow bot_message subtype)
    if (msg.subtype && msg.subtype !== 'bot_message') return;
    if (!msg.text) return;

    // Only filter our OWN bot messages, not messages from other bots/apps
    const isBotMessage = msg.user === botUserId;
    const channelId = msg.channel;
    const jid = jidFromChannelId(channelId);

    // Resolve display name — fall back to user ID
    let senderName = msg.user || 'unknown';
    if (msg.user && msg.user !== botUserId) {
      try {
        const info = await client.users.info({ user: msg.user });
        senderName =
          info.user?.profile?.display_name || info.user?.real_name || msg.user;
      } catch {
        // Non-fatal — use user ID as fallback
      }
    }

    // Emit chat metadata so the DB knows about this channel
    opts.onChatMetadata(
      jid,
      new Date(parseFloat(msg.ts) * 1000).toISOString(),
      undefined, // channel name resolved via syncGroups or separate lookup
      'slack',
      channelId.startsWith('C'), // C* = public/private channel (group), D* = DM
    );

    // Normalize Slack's <@USER_ID> mention to @AssistantName for trigger matching
    let content = msg.text;
    if (botUserId) {
      content = content.replace(
        new RegExp(`<@${botUserId}>`, 'g'),
        `@${process.env.ASSISTANT_NAME || 'Kraken'}`,
      );
    }

    const newMessage: NewMessage = {
      id: `slack-${msg.ts}`,
      chat_jid: jid,
      sender: msg.user || msg.bot_id || 'unknown',
      sender_name: senderName,
      content,
      timestamp: new Date(parseFloat(msg.ts) * 1000).toISOString(),
      is_from_me: msg.user === botUserId,
      is_bot_message: isBotMessage,
      thread_ts: msg.thread_ts,
    };

    opts.onMessage(jid, newMessage);
  });

  return {
    name: 'slack',

    ownsJid(_jid: string): boolean {
      // All JIDs in thekraken2 are Slack channel/DM IDs
      return true;
    },

    async connect() {
      // Patch Socket Mode ping timeouts before starting.
      // Default clientPingTimeout (5s) causes disconnects when the event
      // loop is busy during long agent SDK query processing.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const recv = (app as any).receiver;
      if (recv?.client) {
        recv.client.clientPingTimeout = 30000;
        recv.client.serverPingTimeout = 60000;
        logger.info('Socket Mode ping timeouts extended (30s/60s)');

        // Monitor for disconnects and log them
        recv.client.on('disconnect', () => {
          logger.warn(
            'Socket Mode disconnected — auto-reconnect should handle this',
          );
          connected = false;
        });
        recv.client.on('connected', () => {
          logger.info('Socket Mode reconnected');
          connected = true;
        });
        recv.client.on('reconnecting', () => {
          logger.info('Socket Mode reconnecting...');
        });
      }

      await app.start();
      connected = true;

      // Resolve bot user ID for self-message filtering
      try {
        const auth = await app.client.auth.test();
        botUserId = auth.user_id as string;
        logger.info({ botUserId }, 'Slack connected');
      } catch (err) {
        logger.warn({ err }, 'Could not resolve bot user ID');
      }
    },

    async sendMessage(channelId: string, text: string, threadTs?: string) {
      await app.client.chat.postMessage({
        channel: channelId,
        text,
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
    },

    isConnected() {
      return connected;
    },

    async setTyping(_channelId: string, _isTyping: boolean) {
      // Slack does not expose a public typing indicator API for bots.
      // No-op — callers handle null setTyping gracefully.
    },

    async disconnect() {
      await app.stop();
      connected = false;
      logger.info('Slack disconnected');
    },
  };
}
