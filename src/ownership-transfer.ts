/**
 * Ownership transfer reporting.
 *
 * Formats the transfer report from enclave_sync responses into plain-language
 * messages. Never mentions annotations, Kubernetes, or deployments.
 */

export interface EnclaveSyncResult {
  updated?: string[];
  transfers?: Array<{
    tentacle_name: string;
    from_owner: string;
    to_owner: string;
    success: boolean;
    error?: string;
  }>;
  [key: string]: unknown;
}

/**
 * Format an ownership transfer report from enclave_sync response.
 * Returns an empty string if no transfers occurred.
 */
export function formatOwnershipTransferReport(
  result: EnclaveSyncResult,
): string {
  const transfers = result.transfers ?? [];
  if (transfers.length === 0) return '';

  const succeeded = transfers.filter((t) => t.success).length;
  const failed = transfers.filter((t) => !t.success).length;

  const parts: string[] = [];

  if (succeeded > 0) {
    parts.push(
      `${succeeded} tentacle${succeeded === 1 ? '' : 's'} ${succeeded === 1 ? 'was' : 'were'} transferred to the enclave owner.`,
    );
  }

  if (failed > 0) {
    parts.push(
      `${failed} transfer${failed === 1 ? '' : 's'} failed — the enclave owner should check these manually.`,
    );
  }

  return parts.join(' ');
}

/**
 * Build the full removal confirmation message, including any transfer report.
 */
export function buildRemovalMessage(
  displayName: string,
  result: EnclaveSyncResult,
): string {
  const base = `${displayName} has been removed from this enclave.`;
  const transfers = formatOwnershipTransferReport(result);
  return transfers ? `${base} ${transfers}` : base;
}
