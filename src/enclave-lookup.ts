/**
 * Enclave lookup: resolves Slack channel IDs to enclave names.
 * Caches results with a TTL to avoid per-event MCP calls.
 */

import { logger } from './logger.js';

export interface EnclaveLookupEntry {
  enclaveName: string;
  channelId: string;
  fetchedAt: number;
}

const CACHE_TTL_MS = 60_000; // 1 minute

const cache = new Map<string, EnclaveLookupEntry>();

export function invalidateEnclaveCache(channelId: string): void {
  cache.delete(channelId);
}

/**
 * Resolve a Slack channel ID to the enclave name bound to it.
 * Returns undefined if the channel is not bound to any enclave.
 */
export async function resolveEnclaveForChannel(
  channelId: string,
  enclaveName: string | undefined,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<string | undefined> {
  // If enclave name is passed directly (from registered group), use it
  if (enclaveName) {
    return enclaveName;
  }

  // Check cache
  const cached = cache.get(channelId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.enclaveName;
  }

  // Query MCP
  try {
    const result = (await mcpCall('enclave_info', {
      channel_id: channelId,
    })) as {
      name?: string;
      enclave_name?: string;
    };
    const name = result?.name || result?.enclave_name;
    if (!name) return undefined;

    cache.set(channelId, {
      enclaveName: name,
      channelId,
      fetchedAt: Date.now(),
    });
    return name;
  } catch (err) {
    logger.debug(
      { channelId, err },
      'enclave-lookup: channel not bound to enclave',
    );
    return undefined;
  }
}
