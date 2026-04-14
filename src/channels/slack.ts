/**
 * Slack channel for The Kraken.
 *
 * Dual-mode transport controlled by SLACK_MODE env var:
 *   - "http" (default/production): Bolt HTTP receiver on port 3000.
 *     Slack POSTs events to /slack/events. Stateless, no polling needed.
 *   - "socket": Bolt Socket Mode (WebSocket). Useful for local dev
 *     without a public HTTPS endpoint.
 *
 * Both modes feed through the same app.event('message', ...) handler.
 * Outbound messages are tracked via storeOutboundMessage() for restart resilience.
 */
import { App, LogLevel } from '@slack/bolt';
import type { CustomRoute } from '@slack/bolt/dist/receivers/custom-routes.js';

import { readEnvFile } from '../env.js';
import { logger } from '../logger.js';
import { storeOutboundMessage } from '../db.js';
import { NewMessage, OnChatMetadata, OnInboundMessage } from '../types.js';
import type { ChannelEvent, OnChannelEvent } from '../channel-events.js';
import { getValidTokenForUser } from '../oidc.js';
import { directMcpCall } from '../mcp-client.js';
import {
  buildHomeTab,
  buildUnauthenticatedHomeTab,
  type EnclaveData,
} from '../slack-home-tab.js';

export type { ChannelEvent, OnChannelEvent };

export interface SlackChannelOpts {
  onMessage: OnInboundMessage;
  onChatMetadata: OnChatMetadata;
  knownChannelIds?: string[];
  /** Bolt CustomRoute for /healthz — provided in HTTP mode, omit in socket mode. */
  healthRoute?: CustomRoute;
  /** Optional handler for channel lifecycle events (join/leave/archive/rename). */
  onChannelEvent?: OnChannelEvent;
  /** Called when the bot is added to a channel, with the resolved channel name. */
  onBotJoinedChannel?: (
    channelId: string,
    channelName: string,
    channelType: 'public' | 'private',
  ) => void;
  /** Getter for the discovered Chroma base URL (MCP discovery → env var fallback). */
  getChromaBaseUrl?: () => string;
}

export interface SlackChannel {
  name: string;
  connect(): Promise<void>;
  sendMessage(
    channelId: string,
    text: string,
    threadTs?: string,
    blocks?: unknown[],
  ): Promise<void>;
  postEphemeral(
    channelId: string,
    userId: string,
    text: string,
    blocks?: unknown[],
  ): Promise<void>;
  isConnected(): boolean;
  ownsJid(jid: string): boolean;
  setTyping(channelId: string, isTyping: boolean): Promise<void>;
  disconnect(): Promise<void>;
  /** Epoch ms of last event received. */
  lastEventTime(): number;
  /** Discover all channels the bot is a member of. */
  discoverChannels(): Promise<
    Array<{
      id: string;
      name: string;
      type: 'public' | 'private' | 'dm' | 'mpim';
    }>
  >;
  /** Resolve a Slack user ID to their email address. */
  resolveUserEmail(userId: string): Promise<string | undefined>;
  /** List all member user IDs in a channel (for drift detection). */
  listChannelMembers(channelId: string): Promise<string[]>;
  /** Expose the bot user ID (set after connect). */
  getBotUserId(): string | undefined;
  /** Return the Slack user ID of the channel creator, or undefined if not available. */
  getChannelCreator(channelId: string): Promise<string | undefined>;
}

function jidFromChannelId(channelId: string): string {
  return channelId;
}

export function createSlackChannel(opts: SlackChannelOpts): SlackChannel {
  const slackMode = process.env.SLACK_MODE || 'http';

  let app: App;

  if (slackMode === 'http') {
    const secrets = readEnvFile(['SLACK_BOT_TOKEN', 'SLACK_SIGNING_SECRET']);
    const botToken = process.env.SLACK_BOT_TOKEN || secrets.SLACK_BOT_TOKEN;
    const signingSecret =
      process.env.SLACK_SIGNING_SECRET || secrets.SLACK_SIGNING_SECRET;

    if (!botToken || !signingSecret) {
      throw new Error(
        'SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET are required for HTTP mode. Set them in .env',
      );
    }

    const customRoutes: CustomRoute[] = [];
    if (opts.healthRoute) {
      customRoutes.push(opts.healthRoute);
    }

    app = new App({
      token: botToken,
      signingSecret,
      customRoutes,
      processBeforeResponse: true,
      logLevel: LogLevel.WARN,
    });
  } else {
    const secrets = readEnvFile(['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN']);
    const botToken = process.env.SLACK_BOT_TOKEN || secrets.SLACK_BOT_TOKEN;
    const appToken = process.env.SLACK_APP_TOKEN || secrets.SLACK_APP_TOKEN;

    if (!botToken || !appToken) {
      throw new Error(
        'SLACK_BOT_TOKEN and SLACK_APP_TOKEN are required for socket mode. Set them in .env',
      );
    }

    app = new App({
      token: botToken,
      socketMode: true,
      appToken,
      logLevel: LogLevel.WARN,
    });
  }

  let connected = false;
  let botUserId: string | undefined;

  // Track channels for auto-registration context
  const knownChannels = new Set<string>(opts.knownChannelIds || []);

  // --- Event flow tracking ---
  let _lastEventTime = Date.now();

  function touchEvent(): void {
    _lastEventTime = Date.now();
  }

  // --- Shared message processing ---

  async function resolveDisplayName(userId: string): Promise<string> {
    try {
      const info = await app.client.users.info({ user: userId });
      return info.user?.profile?.display_name || info.user?.real_name || userId;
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
    touchEvent();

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

  // --- Event handler — works with both HTTP and Socket Mode transports ---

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

  // --- App Home Tab ---

  app.event('app_home_opened', async ({ event, client }) => {
    const slackUserId = event.user;
    touchEvent();

    let view;
    try {
      const token = await getValidTokenForUser(slackUserId);

      if (!token) {
        view = buildUnauthenticatedHomeTab();
      } else {
        // Resolve the user's email for ownership checks
        let userEmail: string | undefined;
        try {
          const userInfo = await app.client.users.info({ user: slackUserId });
          userEmail =
            userInfo.user?.profile?.email ?? userInfo.user?.name ?? undefined;
        } catch (err) {
          logger.warn(
            { slackUserId, err },
            'app_home: failed to resolve user email',
          );
        }

        // Fetch enclave list
        let enclaveEntries: Array<{
          name: string;
          owner?: string;
          members?: string[];
        }> = [];
        try {
          const enclaveResult = (await directMcpCall(
            'enclave_list',
            {},
            token,
          )) as {
            enclaves?: Array<{
              name: string;
              owner?: string;
              members?: string[];
            }>;
          };
          enclaveEntries = enclaveResult.enclaves ?? [];
        } catch (err) {
          logger.warn(
            { slackUserId, err },
            'app_home: failed to fetch enclave list',
          );
          // Show error state — still publish something
          await client.views.publish({
            user_id: slackUserId,
            view: {
              type: 'home',
              blocks: [
                {
                  type: 'section',
                  text: {
                    type: 'mrkdwn',
                    text: ':warning: Unable to load your enclaves. Try again in a moment.',
                  },
                },
              ],
            },
          });
          return;
        }

        const chromaBaseUrl =
          opts.getChromaBaseUrl?.() || process.env.CHROMA_BASE_URL;

        const enclaveData: EnclaveData[] = await Promise.all(
          enclaveEntries.map(async ({ name, owner }) => {
            let tentacleCount = 0;
            let healthyCount = 0;

            try {
              const wfResult = (await directMcpCall(
                'wf_list',
                { enclave: name },
                token,
              )) as { workflows?: Array<unknown> };
              tentacleCount = (wfResult.workflows ?? []).length;
            } catch (err) {
              logger.warn(
                { slackUserId, name, err },
                'app_home: failed to fetch wf_list',
              );
            }

            try {
              const healthResult = (await directMcpCall(
                'wf_health_enclave',
                { enclave: name },
                token,
              )) as { healthy?: number; total?: number };
              healthyCount = healthResult.healthy ?? 0;
              if (tentacleCount === 0 && healthResult.total) {
                tentacleCount = healthResult.total;
              }
            } catch (err) {
              logger.warn(
                { slackUserId, name, err },
                'app_home: failed to fetch wf_health_enclave',
              );
              healthyCount = tentacleCount; // assume healthy if we can't check
            }

            const isOwner =
              userEmail != null && owner != null && owner === userEmail;
            const enclave: EnclaveData = {
              name,
              tentacleCount,
              healthyCount,
              role: isOwner ? 'owner' : 'member',
            };

            if (chromaBaseUrl) {
              enclave.chromaUrl = `${chromaBaseUrl}/enclaves/${name}`;
            }

            return enclave;
          }),
        );

        view = buildHomeTab(enclaveData);
      }
    } catch (err) {
      logger.warn(
        { slackUserId, err },
        'app_home: unexpected error building Home Tab',
      );
      view = buildUnauthenticatedHomeTab();
    }

    try {
      await client.views.publish({
        user_id: slackUserId,
        view,
      });
    } catch (err) {
      logger.warn(
        { slackUserId, err },
        'app_home: failed to publish Home Tab view',
      );
    }
  });

  // --- Channel lifecycle event handlers ---

  app.event('member_joined_channel', async ({ event }) => {
    touchEvent();

    // When the bot itself is added to a channel, resolve the channel name
    // and notify the orchestrator so it can register with the real name.
    if (event.user === botUserId && opts.onBotJoinedChannel) {
      try {
        const info = await app.client.conversations.info({
          channel: event.channel,
        });
        const ch = info.channel as
          | {
              name?: string;
              is_private?: boolean;
            }
          | undefined;
        const name = ch?.name || event.channel;
        const type = ch?.is_private
          ? ('private' as const)
          : ('public' as const);
        opts.onBotJoinedChannel(event.channel, name, type);
      } catch (err) {
        logger.warn(
          { err, channelId: event.channel },
          'slack: failed to resolve channel info on bot join',
        );
      }
      return; // Bot join is handled above, don't forward to channel-events
    }

    if (!opts.onChannelEvent) return;
    await opts
      .onChannelEvent({
        type: 'member_joined',
        channelId: event.channel,
        userId: event.user,
      })
      .catch((err) => {
        logger.warn(
          { err, channelId: event.channel },
          'slack: member_joined_channel handler error',
        );
      });
  });

  app.event('member_left_channel', async ({ event }) => {
    touchEvent();
    if (!opts.onChannelEvent) return;
    await opts
      .onChannelEvent({
        type: 'member_left',
        channelId: event.channel,
        userId: event.user,
      })
      .catch((err) => {
        logger.warn(
          { err, channelId: event.channel },
          'slack: member_left_channel handler error',
        );
      });
  });

  app.event('channel_archive', async ({ event }) => {
    touchEvent();
    if (!opts.onChannelEvent) return;
    await opts
      .onChannelEvent({
        type: 'channel_archive',
        channelId: event.channel,
      })
      .catch((err) => {
        logger.warn(
          { err, channelId: event.channel },
          'slack: channel_archive handler error',
        );
      });
  });

  interface ChannelRenameEvent {
    type: string;
    channel: string | { id: string; name?: string };
    name?: string;
  }

  app.event('channel_rename', async (args: { event: ChannelRenameEvent }) => {
    const event = args.event;
    touchEvent();
    if (!opts.onChannelEvent) return;
    // The rename event has the name in event.channel (as object with name) or in event.name
    const newName =
      typeof event.channel === 'object' ? event.channel.name : event.name;
    const channelId =
      typeof event.channel === 'object' ? event.channel.id : event.channel;
    await opts
      .onChannelEvent({
        type: 'channel_rename',
        channelId,
        newName,
      })
      .catch((err) => {
        logger.warn({ err, channelId }, 'slack: channel_rename handler error');
      });
  });

  // --- Public interface ---

  return {
    name: 'slack',

    ownsJid(_jid: string): boolean {
      return true;
    },

    async connect() {
      await app.start();
      connected = true;

      try {
        const auth = await app.client.auth.test();
        botUserId = auth.user_id as string;
        logger.info({ botUserId, mode: slackMode }, 'Slack connected');
      } catch (err) {
        logger.warn({ err }, 'Could not resolve bot user ID');
      }
    },

    async sendMessage(
      channelId: string,
      text: string,
      threadTs?: string,
      blocks?: unknown[],
    ) {
      try {
        const result = await app.client.chat.postMessage({
          channel: channelId,
          text,
          ...(blocks?.length ? { blocks } : {}),
          ...(threadTs ? { thread_ts: threadTs } : {}),
        });
        storeOutboundMessage(
          channelId,
          threadTs,
          result.ts as string | undefined,
          text,
          'sent',
        );
      } catch (err) {
        storeOutboundMessage(
          channelId,
          threadTs,
          undefined,
          text,
          'failed',
          String(err),
        );
        throw err;
      }
    },

    isConnected() {
      return connected;
    },

    lastEventTime() {
      return _lastEventTime;
    },

    async setTyping(_channelId: string, _isTyping: boolean) {
      // Slack does not expose a public typing indicator API for bots.
    },

    async postEphemeral(
      channelId: string,
      userId: string,
      text: string,
      blocks?: unknown[],
    ) {
      await app.client.chat.postEphemeral({
        channel: channelId,
        user: userId,
        text,
        ...(blocks?.length ? { blocks } : {}),
      });
    },

    async discoverChannels() {
      const result = await app.client.users.conversations({
        types: 'public_channel,private_channel,im,mpim',
        limit: 200,
      });
      return (result.channels || []).map((ch) => ({
        id: ch.id as string,
        name: (ch.name || ch.user || ch.id) as string,
        type: ch.is_im
          ? ('dm' as const)
          : ch.is_mpim
            ? ('mpim' as const)
            : ch.is_private
              ? ('private' as const)
              : ('public' as const),
      }));
    },

    async resolveUserEmail(userId: string) {
      try {
        const info = await app.client.users.info({ user: userId });
        return info.user?.profile?.email || undefined;
      } catch {
        return undefined;
      }
    },

    async listChannelMembers(channelId: string): Promise<string[]> {
      try {
        const result = await app.client.conversations.members({
          channel: channelId,
          limit: 200,
        });
        return (result.members ?? []) as string[];
      } catch (err) {
        logger.warn(
          { channelId, err },
          'slack: failed to list channel members',
        );
        throw err;
      }
    },

    getBotUserId(): string | undefined {
      return botUserId;
    },

    async getChannelCreator(channelId: string): Promise<string | undefined> {
      try {
        const result = await app.client.conversations.info({
          channel: channelId,
        });
        const ch = result.channel as { creator?: string } | undefined;
        return ch?.creator ?? undefined;
      } catch (err) {
        logger.warn({ channelId, err }, 'slack: failed to get channel creator');
        return undefined;
      }
    },

    async disconnect() {
      await app.stop();
      connected = false;
      logger.info('Slack disconnected');
    },
  };
}
