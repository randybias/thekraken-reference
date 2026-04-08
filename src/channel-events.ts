/**
 * Channel event handlers for Slack lifecycle events.
 *
 * Processes member_joined_channel, member_left_channel, channel_archive,
 * and channel_rename events and routes them to MCP enclave_sync calls.
 *
 * These are best-effort: if MCP calls fail, they are logged. Drift
 * detection catches anything missed.
 */

import { logger } from './logger.js';
import { invalidateAuthzCache } from './authz.js';
import { formatOwnershipTransferReport } from './ownership-transfer.js';

export type ChannelEventType =
  | 'member_joined'
  | 'member_left'
  | 'channel_archive'
  | 'channel_rename';

export interface ChannelEvent {
  type: ChannelEventType;
  channelId: string;
  userId?: string; // for join/leave events
  newName?: string; // for rename events
}

export type OnChannelEvent = (event: ChannelEvent) => Promise<void>;

export interface EnclaveSyncResult {
  updated?: string[];
  transfers?: Array<{ tentacle: string; from: string; to: string }>;
  transfer_count?: number;
  failed_transfers?: number;
  [key: string]: unknown;
}

/**
 * Handle a channel lifecycle event.
 * Resolves user emails, checks enclave membership, and calls enclave_sync.
 */
export async function handleChannelEvent(
  event: ChannelEvent,
  enclaveName: string | undefined,
  resolveEmail: (userId: string) => Promise<string | undefined>,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
  botUserId: string,
  getEnclaveInfo: (
    name: string,
  ) => Promise<
    { owner: string; members: string[]; status: string } | undefined
  >,
): Promise<void> {
  if (!enclaveName) {
    logger.debug({ event }, 'channel-events: no enclave for channel, ignoring');
    return;
  }

  switch (event.type) {
    case 'member_joined':
      await handleMemberJoined(event, enclaveName, botUserId);
      break;

    case 'member_left':
      await handleMemberLeft(
        event,
        enclaveName,
        resolveEmail,
        mcpCall,
        botUserId,
        getEnclaveInfo,
      );
      break;

    case 'channel_archive':
      await handleChannelArchive(event, enclaveName, mcpCall);
      break;

    case 'channel_rename':
      await handleChannelRename(event, enclaveName, mcpCall);
      break;

    default:
      logger.debug({ event }, 'channel-events: unknown event type');
  }
}

async function handleMemberJoined(
  event: ChannelEvent,
  enclaveName: string,
  botUserId: string,
): Promise<void> {
  if (event.userId === botUserId) {
    logger.debug(
      { enclaveName },
      'channel-events: bot joined channel, ignoring',
    );
    return;
  }
  // Join = visitor, no annotation change
  logger.debug(
    { enclaveName, userId: event.userId },
    'channel-events: member joined (visitor, no action)',
  );
}

async function handleMemberLeft(
  event: ChannelEvent,
  enclaveName: string,
  resolveEmail: (userId: string) => Promise<string | undefined>,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
  botUserId: string,
  getEnclaveInfo: (
    name: string,
  ) => Promise<
    { owner: string; members: string[]; status: string } | undefined
  >,
): Promise<void> {
  if (event.userId === botUserId) {
    logger.debug({ enclaveName }, 'channel-events: bot left channel, ignoring');
    return;
  }

  if (!event.userId) {
    logger.warn({ enclaveName }, 'channel-events: member_left missing userId');
    return;
  }

  const email = await resolveEmail(event.userId);
  if (!email) {
    logger.warn(
      { enclaveName, userId: event.userId },
      'channel-events: could not resolve email for leaving user',
    );
    return;
  }

  // Check if the user is actually a member (not just a visitor)
  const info = await getEnclaveInfo(enclaveName);
  if (!info) {
    logger.debug(
      { enclaveName },
      'channel-events: enclave not found, skipping member_left',
    );
    return;
  }

  if (!info.members.includes(email)) {
    logger.debug(
      { enclaveName, email },
      'channel-events: leaving user is a visitor, no action',
    );
    return;
  }

  try {
    const result = (await mcpCall('enclave_sync', {
      name: enclaveName,
      remove_members: [email],
    })) as EnclaveSyncResult;

    invalidateAuthzCache(enclaveName);

    const transferReport = formatOwnershipTransferReport(result);
    logger.info(
      {
        enclaveName,
        email,
        transfers: result.transfer_count ?? 0,
        transferReport,
      },
      'channel-events: member removed on leave',
    );
  } catch (err) {
    logger.error(
      { enclaveName, email, err },
      'channel-events: failed to remove member on leave',
    );
  }
}

async function handleChannelArchive(
  event: ChannelEvent,
  enclaveName: string,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  try {
    await mcpCall('enclave_sync', {
      name: enclaveName,
      new_status: 'frozen',
    });

    invalidateAuthzCache(enclaveName);
    logger.info(
      { enclaveName, channelId: event.channelId },
      'channel-events: enclave frozen on archive',
    );
  } catch (err) {
    logger.error(
      { enclaveName, err },
      'channel-events: failed to freeze enclave on archive',
    );
  }
}

async function handleChannelRename(
  event: ChannelEvent,
  enclaveName: string,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  if (!event.newName) {
    logger.warn(
      { enclaveName },
      'channel-events: channel_rename missing newName',
    );
    return;
  }

  try {
    await mcpCall('enclave_sync', {
      name: enclaveName,
      new_channel_name: event.newName,
    });

    logger.info(
      { enclaveName, newName: event.newName },
      'channel-events: enclave channel name updated on rename',
    );
  } catch (err) {
    logger.error(
      { enclaveName, newName: event.newName, err },
      'channel-events: failed to update channel name on rename',
    );
  }
}
