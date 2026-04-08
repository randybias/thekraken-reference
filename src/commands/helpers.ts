/**
 * Shared helpers for enclave commands.
 */

import { getAuthzCache } from '../authz.js';
import type { CommandContext } from './router.js';

/**
 * Get enclave owner from cache or MCP.
 */
export async function getEnclaveOwner(
  ctx: CommandContext,
): Promise<string | null> {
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
