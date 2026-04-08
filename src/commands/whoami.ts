/**
 * @kraken whoami command — reports the user's role in the enclave.
 */

import { logger } from '../logger.js';
import type { CommandContext } from './router.js';

/**
 * @kraken whoami
 * Responds with the user's role (owner/member/visitor) in this enclave.
 */
export async function handleWhoami(ctx: CommandContext): Promise<void> {
  try {
    const result = (await ctx.mcpCall('enclave_info', {
      name: ctx.enclaveName,
    })) as {
      owner?: string;
      members?: string[];
    };

    if (!result?.owner) {
      await ctx.sendMessage(
        `You're in channel *#${ctx.enclaveName}*. I can't find enclave information for this channel — it may not be set up as an enclave yet.`,
      );
      return;
    }

    let role: string;
    if (ctx.senderEmail === result.owner) {
      role = 'the owner';
    } else if ((result.members ?? []).includes(ctx.senderEmail)) {
      role = 'a member';
    } else {
      role = 'a visitor';
    }

    logger.debug(
      { enclaveName: ctx.enclaveName, email: ctx.senderEmail, role },
      'command: whoami',
    );
    await ctx.sendMessage(
      `You're ${role} of this enclave (${ctx.senderEmail}).`,
    );
  } catch (err) {
    logger.error(
      { enclaveName: ctx.enclaveName, err },
      'command: whoami failed',
    );
    await ctx.sendMessage(
      'Something went wrong looking up your role. Please try again.',
    );
  }
}
