/**
 * Ownership transfer reporting.
 *
 * Formats the transfer report from enclave_sync responses into plain-language
 * messages. Never mentions annotations, Kubernetes, or deployments.
 */

export interface EnclaveSyncResult {
  updated?: string[];
  transfers?: Array<{ tentacle: string; from: string; to: string }>;
  transfer_count?: number;
  failed_transfers?: number;
  [key: string]: unknown;
}

/**
 * Format an ownership transfer report from enclave_sync response.
 * Returns an empty string if no transfers occurred.
 */
export function formatOwnershipTransferReport(result: EnclaveSyncResult): string {
  const count = result.transfer_count ?? result.transfers?.length ?? 0;
  const failed = result.failed_transfers ?? 0;

  if (count === 0 && failed === 0) return '';

  const parts: string[] = [];

  if (count > 0) {
    parts.push(
      `${count} tentacle${count === 1 ? '' : 's'} ${count === 1 ? 'was' : 'were'} transferred to the enclave owner.`,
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
