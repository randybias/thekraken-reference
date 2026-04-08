import { describe, it, expect } from 'vitest';
import { formatOwnershipTransferReport, buildRemovalMessage } from './ownership-transfer.js';

describe('formatOwnershipTransferReport', () => {
  it('returns empty string when no transfers', () => {
    expect(formatOwnershipTransferReport({})).toBe('');
    expect(formatOwnershipTransferReport({ transfer_count: 0 })).toBe('');
    expect(formatOwnershipTransferReport({ transfers: [] })).toBe('');
  });

  it('reports single transfer', () => {
    const report = formatOwnershipTransferReport({ transfer_count: 1 });
    expect(report).toContain('1 tentacle');
    expect(report).toContain('transferred');
    expect(report).toContain('enclave owner');
  });

  it('reports multiple transfers', () => {
    const report = formatOwnershipTransferReport({ transfer_count: 3 });
    expect(report).toContain('3 tentacles');
  });

  it('reports failed transfers', () => {
    const report = formatOwnershipTransferReport({ transfer_count: 2, failed_transfers: 1 });
    expect(report).toContain('2 tentacle');
    expect(report).toContain('1 transfer');
    expect(report).toContain('failed');
  });

  it('uses transfer array length when transfer_count missing', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        { tentacle: 'wf1', from: 'alice@example.com', to: 'owner@example.com' },
        { tentacle: 'wf2', from: 'alice@example.com', to: 'owner@example.com' },
      ],
    });
    expect(report).toContain('2 tentacle');
  });

  it('never mentions jargon', () => {
    const report = formatOwnershipTransferReport({ transfer_count: 2 });
    expect(report).not.toMatch(/annotation|Kubernetes|deployment|namespace/i);
  });
});

describe('buildRemovalMessage', () => {
  it('builds simple removal message with no transfers', () => {
    const msg = buildRemovalMessage('alice@example.com', {});
    expect(msg).toContain('alice@example.com');
    expect(msg).toContain('removed');
    expect(msg).not.toContain('transferred');
  });

  it('includes transfer report when transfers occurred', () => {
    const msg = buildRemovalMessage('alice@example.com', { transfer_count: 2 });
    expect(msg).toContain('alice@example.com');
    expect(msg).toContain('2 tentacle');
    expect(msg).toContain('transferred');
  });
});
