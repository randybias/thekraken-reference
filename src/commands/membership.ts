/**
 * Membership management commands: add, remove, members.
 *
 * All responses are plain language — no POSIX, mode bits, Kubernetes, namespace jargon.
 */

import { logger } from '../logger.js';
import { invalidateAuthzCache, getAuthzCache } from '../authz.js';
import { buildRemovalMessage } from '../ownership-transfer.js';
import { extractSlackUserIds } from './router.js';
import type { CommandContext } from './router.js';
import type { EnclaveSyncResult } from '../ownership-transfer.js';

/**
 * Resolve the first mentioned Slack user in the text to their email.
 * Returns [slackId, email] or null if not found.
 */
async function resolveMentionedUser(
  text: string,
  ctx: CommandContext,
): Promise<{ slackId: string; email: string } | null> {
  const userIds = extractSlackUserIds(text);
  if (userIds.length === 0) {
    await ctx.sendMessage('Please mention a user with @username.');
    return null;
  }

  const slackId = userIds[0];
  const email = await ctx.resolveEmail(slackId);
  if (!email) {
    await ctx.sendMessage(
      "I couldn't find that user's email. Make sure they have an email set in their Slack profile.",
    );
    return null;
  }

  return { slackId, email };
}

/**
 * Get enclave owner from cache or MCP.
 */
async function getEnclaveOwner(ctx: CommandContext): Promise<string | null> {
  // Try cache first
  const cached = getAuthzCache(ctx.enclaveName);
  if (cached) return cached.info.owner;

  // Fall back to MCP call
  try {
    const result = (await ctx.mcpCall('enclave_info', {
      name: ctx.enclaveName,
    })) as {
      owner?: string;
    };
    return result?.owner ?? null;
  } catch {
    return null;
  }
}

/**
 * Check if sender is the enclave owner.
 * Replies with error message if not.
 */
async function requireOwner(ctx: CommandContext): Promise<boolean> {
  const owner = await getEnclaveOwner(ctx);
  if (!owner) {
    await ctx.sendMessage("I couldn't find information about this enclave.");
    return false;
  }

  if (ctx.senderEmail !== owner) {
    await ctx.sendMessage('Only the enclave owner can add or remove members.');
    return false;
  }

  return true;
}

/**
 * @kraken add @user as member
 */
export async function handleAddMember(
  rawArgs: string,
  ctx: CommandContext,
): Promise<void> {
  const isOwner = await requireOwner(ctx);
  if (!isOwner) return;

  const user = await resolveMentionedUser(rawArgs, ctx);
  if (!user) return;

  try {
    await ctx.mcpCall('enclave_sync', {
      name: ctx.enclaveName,
      add_members: [user.email],
    });

    invalidateAuthzCache(ctx.enclaveName);

    logger.info(
      { enclaveName: ctx.enclaveName, added: user.email },
      'command: member added',
    );
    await ctx.sendMessage(
      `${user.email} has been added as a member of this enclave.`,
    );
  } catch (err) {
    logger.error(
      { enclaveName: ctx.enclaveName, user: user.email, err },
      'command: add member failed',
    );
    await ctx.sendMessage(
      'Something went wrong adding that member. Please try again.',
    );
  }
}

/**
 * @kraken remove @user
 */
export async function handleRemoveMember(
  rawArgs: string,
  ctx: CommandContext,
): Promise<void> {
  const isOwner = await requireOwner(ctx);
  if (!isOwner) return;

  const user = await resolveMentionedUser(rawArgs, ctx);
  if (!user) return;

  // Don't allow removing the owner
  const owner = await getEnclaveOwner(ctx);
  if (owner && user.email === owner) {
    await ctx.sendMessage(
      "The enclave owner can't be removed. Transfer ownership first.",
    );
    return;
  }

  try {
    const result = (await ctx.mcpCall('enclave_sync', {
      name: ctx.enclaveName,
      remove_members: [user.email],
    })) as EnclaveSyncResult;

    invalidateAuthzCache(ctx.enclaveName);

    logger.info(
      { enclaveName: ctx.enclaveName, removed: user.email },
      'command: member removed',
    );
    await ctx.sendMessage(buildRemovalMessage(user.email, result));
  } catch (err) {
    logger.error(
      { enclaveName: ctx.enclaveName, user: user.email, err },
      'command: remove member failed',
    );
    await ctx.sendMessage(
      'Something went wrong removing that member. Please try again.',
    );
  }
}

/**
 * @kraken members
 */
export async function handleListMembers(ctx: CommandContext): Promise<void> {
  try {
    const result = (await ctx.mcpCall('enclave_info', {
      name: ctx.enclaveName,
    })) as {
      owner?: string;
      members?: string[];
      mode?: string;
      status?: string;
    };

    if (!result?.owner) {
      await ctx.sendMessage("I couldn't find information about this enclave.");
      return;
    }

    const lines: string[] = [`*Enclave: #${ctx.enclaveName}*`];
    lines.push(`Owner: ${result.owner}`);

    const members = result.members ?? [];
    if (members.length > 0) {
      lines.push(`Members: ${members.join(', ')}`);
    } else {
      lines.push('Members: (none)');
    }

    // Describe access level in plain language
    const mode = result.mode ?? 'rwxrwx---';
    const memberReadBit = mode[3] !== '-';
    const memberWriteBit = mode[4] !== '-';
    const memberExecBit = mode[5] !== '-';

    const capabilities: string[] = [];
    if (memberReadBit) capabilities.push('view information');
    if (memberWriteBit) capabilities.push('make changes');
    if (memberExecBit) capabilities.push('run tasks');

    if (capabilities.length > 0) {
      lines.push(`Access level: members can ${capabilities.join(', ')}`);
    } else {
      lines.push('Access level: members have no access');
    }

    if (result.status === 'frozen') {
      lines.push(
        'Status: This enclave is frozen (no new tasks can be started)',
      );
    }

    await ctx.sendMessage(lines.join('\n'));
  } catch (err) {
    logger.error(
      { enclaveName: ctx.enclaveName, err },
      'command: list members failed',
    );
    await ctx.sendMessage(
      'Something went wrong fetching the member list. Please try again.',
    );
  }
}
