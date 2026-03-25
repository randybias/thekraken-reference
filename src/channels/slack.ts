/**
 * Slack Socket Mode channel for The Kraken.
 *
 * Uses @slack/bolt in Socket Mode — no public ingress required.
 * All inbound messages and group metadata are delivered via the WebSocket
 * connection. Outbound messages use the Bolt client's chat.postMessage.
 *
 * Includes a watchdog that detects silent socket death and forces reconnect.
 */
import { App, LogLevel } from '@slack/bolt';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';

export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  onReconnect?: () => void; // called after watchdog reconnect to catch missed messages
  knownChannelIds?: string[]; // bootstrap channels for catch-up polling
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

// Watchdog: if no events for this long, force reconnect
const WATCHDOG_CHECK_INTERVAL_MS = 60_000; // check every 60s
const WATCHDOG_STALE_THRESHOLD_MS = 120_000; // 2 minutes without events = stale

export function createSlackChannel(opts: SlackChannelOpts): SlackChannel {
  const secrets = readEnvFile(['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']);
  const botToken = process.env.SLACK_BOT_TOKEN || secrets.SLACK_BOT_TOKEN;
  const appToken = process.env.SLACK_APP_TOKEN || secrets.SLACK_APP_TOKEN;

  if (!botToken || !appToken) {
    throw new Error(
      'SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required. Set them in .env',
    );
  }

  let app = new App({
    token: botToken,
    socketMode: true,
    appToken,
    logLevel: LogLevel.WARN,
  });

  let connected = false;
  let botUserId: string | undefined;
  let lastEventTime = Date.now();
  let watchdogTimer: ReturnType<typeof setInterval> | null = null;
  let reconnecting = false;

  function registerEventHandler(appInstance: App): void {
    appInstance.event('message', async ({ event, client }) => {
      // Update watchdog timestamp on every event
      lastEventTime = Date.now();

      const message = event;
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
      knownChannels.add(channelId);
      const jid = jidFromChannelId(channelId);

      // Resolve display name — fall back to user ID
      let senderName = msg.user || 'unknown';
      if (msg.user && msg.user !== botUserId) {
        try {
          const info = await client.users.info({ user: msg.user });
          senderName =
            info.user?.profile?.display_name ||
            info.user?.real_name ||
            msg.user;
        } catch {
          // Non-fatal — use user ID as fallback
        }
      }

      // Emit chat metadata so the DB knows about this channel
      opts.onChatMetadata(
        jid,
        new Date(parseFloat(msg.ts) * 1000).toISOString(),
        undefined,
        'slack',
        channelId.startsWith('C'),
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
  }

  function patchPingTimeouts(appInstance: App): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const recv = (appInstance as any).receiver;
    if (recv?.client) {
      recv.client.clientPingTimeout = 30000;
      recv.client.serverPingTimeout = 60000;

      recv.client.on('disconnect', () => {
        logger.warn('Socket Mode disconnected');
        connected = false;
      });
      recv.client.on('connected', () => {
        logger.info('Socket Mode reconnected');
        connected = true;
        lastEventTime = Date.now(); // reset watchdog on reconnect
      });
      recv.client.on('reconnecting', () => {
        logger.info('Socket Mode reconnecting...');
      });
    }
  }

  async function forceReconnect(): Promise<void> {
    if (reconnecting) return;
    reconnecting = true;
    const staleSec = Math.round((Date.now() - lastEventTime) / 1000);
    logger.warn(
      { staleSec },
      'Watchdog: socket appears dead, forcing reconnect',
    );

    try {
      // Stop the old app
      try {
        await app.stop();
      } catch (err) {
        logger.warn({ err }, 'Watchdog: error stopping old app (continuing)');
      }

      // Create a fresh App instance with a new WebSocket
      app = new App({
        token: botToken,
        socketMode: true,
        appToken,
        logLevel: LogLevel.WARN,
      });

      // Re-register everything on the new instance
      registerEventHandler(app);
      patchPingTimeouts(app);

      await app.start();
      connected = true;
      lastEventTime = Date.now();

      // Re-resolve bot user ID
      try {
        const auth = await app.client.auth.test();
        botUserId = auth.user_id as string;
      } catch {
        // Non-fatal
      }

      logger.info('Watchdog: reconnect successful');

      // Poll Slack API for messages missed during the dead socket window
      await catchUpMissedMessages();
    } catch (err) {
      logger.error({ err }, 'Watchdog: reconnect failed');
      connected = false;
    } finally {
      reconnecting = false;
    }
  }

  function startWatchdog(): void {
    watchdogTimer = setInterval(async () => {
      const elapsed = Date.now() - lastEventTime;
      if (elapsed > WATCHDOG_STALE_THRESHOLD_MS && !reconnecting) {
        await forceReconnect();
      }
    }, WATCHDOG_CHECK_INTERVAL_MS);
  }

  // Track channels we've seen messages from (for catch-up polling)
  // Bootstrap from opts if provided (registered groups from DB)
  const knownChannels = new Set<string>(opts.knownChannelIds || []);

  async function catchUpMissedMessages(): Promise<void> {
    if (knownChannels.size === 0) return;

    const catchUpSince = Math.floor(lastEventTime / 1000).toString();
    logger.info(
      { channels: knownChannels.size, since: catchUpSince },
      'Watchdog: polling for missed messages',
    );

    for (const channelId of knownChannels) {
      try {
        const result = await app.client.conversations.history({
          channel: channelId,
          oldest: catchUpSince,
          limit: 20,
        });

        const messages = result.messages || [];
        let injected = 0;
        for (const msg of messages.reverse()) {
          // Skip our own messages
          if (msg.user === botUserId) continue;
          // Skip messages without text
          if (!msg.text) continue;
          // Skip subtypes (edits, joins, etc.) except bot_message
          if (msg.subtype && msg.subtype !== 'bot_message') continue;

          const jid = jidFromChannelId(channelId);

          let content = msg.text;
          if (botUserId) {
            content = content.replace(
              new RegExp(`<@${botUserId}>`, 'g'),
              `@${process.env.ASSISTANT_NAME || 'Kraken'}`,
            );
          }

          // Resolve sender name
          let senderName = msg.user || 'unknown';
          if (msg.user) {
            try {
              const info = await app.client.users.info({
                user: msg.user,
              });
              senderName =
                info.user?.profile?.display_name ||
                info.user?.real_name ||
                msg.user;
            } catch {
              // fallback to user ID
            }
          }

          const newMessage: NewMessage = {
            id: `slack-${msg.ts}`,
            chat_jid: jid,
            sender: msg.user || msg.bot_id || 'unknown',
            sender_name: senderName,
            content,
            timestamp: new Date(
              parseFloat(msg.ts as string) * 1000,
            ).toISOString(),
            is_from_me: false,
            is_bot_message: false,
            thread_ts: msg.thread_ts,
          };

          opts.onMessage(jid, newMessage);
          injected++;
        }

        if (injected > 0) {
          logger.info(
            { channelId, injected },
            'Watchdog: injected missed messages',
          );
        }
      } catch (err) {
        logger.warn(
          { channelId, err },
          'Watchdog: failed to poll channel for missed messages',
        );
      }
    }

    // Notify caller to process the injected messages
    if (opts.onReconnect) {
      try {
        opts.onReconnect();
      } catch {
        // Non-fatal
      }
    }
  }

  // Register handler on the initial app instance
  registerEventHandler(app);

  return {
    name: 'slack',

    ownsJid(_jid: string): boolean {
      return true;
    },

    async connect() {
      patchPingTimeouts(app);
      logger.info('Socket Mode ping timeouts extended (30s/60s)');

      await app.start();
      connected = true;
      lastEventTime = Date.now();

      // Resolve bot user ID for self-message filtering
      try {
        const auth = await app.client.auth.test();
        botUserId = auth.user_id as string;
        logger.info({ botUserId }, 'Slack connected');
      } catch (err) {
        logger.warn({ err }, 'Could not resolve bot user ID');
      }

      // Start the watchdog to detect silent socket death
      startWatchdog();
      logger.info(
        {
          checkIntervalSec: WATCHDOG_CHECK_INTERVAL_MS / 1000,
          staleThresholdSec: WATCHDOG_STALE_THRESHOLD_MS / 1000,
        },
        'Socket watchdog started',
      );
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
    },

    async disconnect() {
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      await app.stop();
      connected = false;
      logger.info('Slack disconnected');
    },
  };
}
