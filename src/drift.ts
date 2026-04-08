/**
 * Drift detection: periodic reconciliation of Slack channel members vs enclave annotations.
 *
 * Runs on a configurable interval. For each enclave-bound channel:
 *   1. List Slack channel members
 *   2. Compare against enclave members annotation
 *   3. Remove annotation members who are no longer in the Slack channel
 *
 * Rules:
 * - NEVER auto-add (channel join != membership)
 * - NEVER remove the enclave owner
 * - Skip frozen enclaves
 * - Log all discrepancies, never post to Slack
 * - Handle failures per-enclave: continue with remaining
 */

import { logger } from './logger.js';
import { invalidateAuthzCache } from './authz.js';
import { formatOwnershipTransferReport } from './ownership-transfer.js';
import type { EnclaveSyncResult } from './ownership-transfer.js';

export interface DriftConfig {
  intervalMs: number; // default: 300_000 (5 minutes)
  maxChannelsPerCycle: number; // default: 5
}

export interface EnclaveListItem {
  name: string;
  channelId: string;
  owner: string;
  members: string[];
  status: string; // "active" | "frozen"
}

const DEFAULT_CONFIG: DriftConfig = {
  intervalMs: 300_000,
  maxChannelsPerCycle: 5,
};

/**
 * Start the drift detection loop.
 * Returns a stop function for graceful shutdown.
 */
export function startDriftDetection(
  config: Partial<DriftConfig>,
  getEnclaves: () => Promise<EnclaveListItem[]>,
  getSlackMembers: (channelId: string) => Promise<string[]>,
  resolveEmail: (userId: string) => Promise<string | undefined>,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
): { stop: () => void } {
  const cfg: DriftConfig = { ...DEFAULT_CONFIG, ...config };

  // Round-robin offset for channel cycling (per-invocation state)
  let cycleOffset = 0;
  let running = true;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  async function runCycle(): Promise<void> {
    if (!running) return;

    try {
      const enclaves = await getEnclaves();
      if (enclaves.length === 0) {
        logger.debug('drift: no enclaves to check');
        return;
      }

      // Round-robin: pick up to maxChannelsPerCycle starting from cycleOffset
      const batch: EnclaveListItem[] = [];
      for (let i = 0; i < cfg.maxChannelsPerCycle && i < enclaves.length; i++) {
        batch.push(enclaves[(cycleOffset + i) % enclaves.length]);
      }
      cycleOffset = (cycleOffset + cfg.maxChannelsPerCycle) % enclaves.length;

      logger.debug(
        { count: batch.length, total: enclaves.length },
        'drift: checking enclaves',
      );

      for (const enclave of batch) {
        await checkEnclave(enclave, getSlackMembers, resolveEmail, mcpCall);
      }
    } catch (err) {
      logger.error({ err }, 'drift: cycle failed');
    }
  }

  function schedule(): void {
    if (!running) return;
    timeoutHandle = setTimeout(async () => {
      await runCycle();
      schedule();
    }, cfg.intervalMs);
  }

  // Start first cycle after initial interval
  schedule();
  logger.info(
    {
      intervalMs: cfg.intervalMs,
      maxChannelsPerCycle: cfg.maxChannelsPerCycle,
    },
    'drift: started',
  );

  return {
    stop() {
      running = false;
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      logger.info('drift: stopped');
    },
  };
}

async function checkEnclave(
  enclave: EnclaveListItem,
  getSlackMembers: (channelId: string) => Promise<string[]>,
  resolveEmail: (userId: string) => Promise<string | undefined>,
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  // Skip frozen enclaves
  if (enclave.status === 'frozen') {
    logger.debug({ enclave: enclave.name }, 'drift: skipping frozen enclave');
    return;
  }

  // Get Slack channel members
  let slackUserIds: string[];
  try {
    slackUserIds = await getSlackMembers(enclave.channelId);
  } catch (err) {
    logger.error(
      { enclave: enclave.name, channelId: enclave.channelId, err },
      'drift: failed to list Slack members',
    );
    return;
  }

  // Resolve Slack user IDs to emails
  const slackEmails = new Set<string>();
  for (const userId of slackUserIds) {
    try {
      const email = await resolveEmail(userId);
      if (email) slackEmails.add(email);
    } catch (err) {
      logger.debug({ userId, err }, 'drift: could not resolve email, skipping');
    }
  }

  // Find annotation members who are no longer in Slack
  const toRemove: string[] = [];
  for (const memberEmail of enclave.members) {
    // Never remove the owner
    if (memberEmail.toLowerCase() === enclave.owner.toLowerCase()) {
      if (!slackEmails.has(memberEmail)) {
        logger.warn(
          { enclave: enclave.name, owner: memberEmail },
          'drift: enclave owner not in Slack channel',
        );
      }
      continue;
    }

    if (!slackEmails.has(memberEmail)) {
      logger.info(
        { enclave: enclave.name, email: memberEmail },
        'drift: member not in Slack, queuing removal',
      );
      toRemove.push(memberEmail);
    }
  }

  // Log Slack members not in annotation (debug only — join != membership)
  for (const email of slackEmails) {
    if (email !== enclave.owner && !enclave.members.includes(email)) {
      logger.debug(
        { enclave: enclave.name, email },
        'drift: Slack member not in annotation (visitor)',
      );
    }
  }

  if (toRemove.length === 0) {
    logger.debug({ enclave: enclave.name }, 'drift: no drift detected');
    return;
  }

  // Remove stale members
  try {
    const result = (await mcpCall('enclave_sync', {
      name: enclave.name,
      remove_members: toRemove,
    })) as EnclaveSyncResult;

    invalidateAuthzCache(enclave.name);

    const transferReport = formatOwnershipTransferReport(result);
    logger.info(
      {
        enclave: enclave.name,
        removed: toRemove,
        transferReport: transferReport || 'none',
      },
      'drift: removed stale members',
    );
  } catch (err) {
    logger.error(
      { enclave: enclave.name, toRemove, err },
      'drift: failed to remove stale members',
    );
  }
}
