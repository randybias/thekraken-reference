import { describe, it, expect } from 'vitest';
import {
  formatOwnershipTransferReport,
  buildRemovalMessage,
} from './ownership-transfer.js';

describe('formatOwnershipTransferReport', () => {
  it('returns empty string when no transfers', () => {
    expect(formatOwnershipTransferReport({})).toBe('');
    expect(formatOwnershipTransferReport({ transfers: [] })).toBe('');
  });

  it('reports single transfer', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
      ],
    });
    expect(report).toContain('1 tentacle');
    expect(report).toContain('transferred');
    expect(report).toContain('enclave owner');
  });

  it('reports multiple transfers', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf2',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf3',
          from_owner: 'bob@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
      ],
    });
    expect(report).toContain('3 tentacles');
  });

  it('reports failed transfers', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf2',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf3',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: false,
          error: 'conflict',
        },
      ],
    });
    expect(report).toContain('2 tentacle');
    expect(report).toContain('1 transfer');
    expect(report).toContain('failed');
  });

  it('counts successes from transfer array', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf2',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
      ],
    });
    expect(report).toContain('2 tentacle');
  });

  it('never mentions jargon', () => {
    const report = formatOwnershipTransferReport({
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf2',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
      ],
    });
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
    const msg = buildRemovalMessage('alice@example.com', {
      transfers: [
        {
          tentacle_name: 'wf1',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
        {
          tentacle_name: 'wf2',
          from_owner: 'alice@example.com',
          to_owner: 'owner@example.com',
          success: true,
        },
      ],
    });
    expect(msg).toContain('alice@example.com');
    expect(msg).toContain('2 tentacle');
    expect(msg).toContain('transferred');
  });
});
