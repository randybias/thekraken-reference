import { describe, it, expect } from 'vitest';
import { evaluateToolCall, getAllowedTentacularTools } from './mcp-scope.js';

const MCP = 'mcp__tentacular__';

describe('evaluateToolCall', () => {
  describe('enclave mode', () => {
    const enclave = 'my-enclave';

    it('injects namespace for scoped tools', () => {
      const result = evaluateToolCall(`${MCP}wf_list`, {}, enclave);
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput).toEqual({ namespace: enclave });
      }
    });

    it('injects namespace even when empty params', () => {
      const result = evaluateToolCall(
        `${MCP}wf_describe`,
        { name: 'my-wf' },
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput).toEqual({
          name: 'my-wf',
          namespace: enclave,
        });
      }
    });

    it('overwrites incorrect namespace', () => {
      // Agent tries to pass a different namespace — blocked
      const result = evaluateToolCall(
        `${MCP}wf_list`,
        { namespace: 'other-enclave' },
        enclave,
      );
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('other-enclave');
      }
    });

    it('allows same namespace passthrough', () => {
      const result = evaluateToolCall(
        `${MCP}wf_list`,
        { namespace: enclave },
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput).toEqual({ namespace: enclave });
      }
    });

    it('blocks ns_create', () => {
      const result = evaluateToolCall(
        `${MCP}ns_create`,
        { name: 'foo' },
        enclave,
      );
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('not available in enclave mode');
      }
    });

    it('blocks ns_delete', () => {
      const result = evaluateToolCall(
        `${MCP}ns_delete`,
        { name: 'foo' },
        enclave,
      );
      expect(result.allowed).toBe(false);
    });

    it('blocks ns_list', () => {
      const result = evaluateToolCall(`${MCP}ns_list`, {}, enclave);
      expect(result.allowed).toBe(false);
    });

    it('blocks enclave_provision', () => {
      const result = evaluateToolCall(
        `${MCP}enclave_provision`,
        { name: 'new-enclave' },
        enclave,
      );
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('Slack channel');
      }
    });

    it('blocks enclave_deprovision', () => {
      const result = evaluateToolCall(`${MCP}enclave_deprovision`, {}, enclave);
      expect(result.allowed).toBe(false);
    });

    it('blocks enclave_list', () => {
      const result = evaluateToolCall(`${MCP}enclave_list`, {}, enclave);
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('DM');
      }
    });

    it('blocks platform operator tools', () => {
      for (const tool of [
        'cluster_preflight',
        'cluster_profile',
        'audit_rbac',
        'audit_netpol',
        'audit_psa',
        'gvisor_check',
        'exo_status',
        'proxy_status',
      ]) {
        const result = evaluateToolCall(`${MCP}${tool}`, {}, enclave);
        expect(result.allowed).toBe(false);
      }
    });

    it('allows health_cluster_summary without namespace injection', () => {
      const result = evaluateToolCall(
        `${MCP}health_cluster_summary`,
        {},
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput).toBeUndefined();
      }
    });

    it('allows health_nodes without namespace injection', () => {
      const result = evaluateToolCall(`${MCP}health_nodes`, {}, enclave);
      expect(result.allowed).toBe(true);
    });

    it('allows enclave_info scoped to own enclave', () => {
      const result = evaluateToolCall(`${MCP}enclave_info`, {}, enclave);
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput).toEqual({ name: enclave });
      }
    });

    it('blocks enclave_info for other enclave', () => {
      const result = evaluateToolCall(
        `${MCP}enclave_info`,
        { name: 'other-enclave' },
        enclave,
      );
      expect(result.allowed).toBe(false);
    });

    it('allows enclave_sync scoped to own enclave', () => {
      const result = evaluateToolCall(
        `${MCP}enclave_sync`,
        { add_members: ['alice@example.com'] },
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput?.name).toBe(enclave);
      }
    });

    it('allows wf_run scoped to own enclave', () => {
      const result = evaluateToolCall(
        `${MCP}wf_run`,
        { name: 'my-workflow' },
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput?.namespace).toBe(enclave);
      }
    });

    it('allows wf_remove scoped to own enclave', () => {
      const result = evaluateToolCall(
        `${MCP}wf_remove`,
        { name: 'old-workflow' },
        enclave,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        expect(result.updatedInput?.namespace).toBe(enclave);
      }
    });

    it('blocks unknown tentacular tools', () => {
      const result = evaluateToolCall(`${MCP}some_future_tool`, {}, enclave);
      expect(result.allowed).toBe(false);
      if (!result.allowed) {
        expect(result.reason).toContain('not recognized');
      }
    });
  });

  describe('DM mode (no enclave)', () => {
    it('allows read-only tools', () => {
      for (const tool of [
        'wf_list',
        'wf_describe',
        'wf_health',
        'enclave_list',
        'enclave_info',
      ]) {
        const result = evaluateToolCall(`${MCP}${tool}`, {}, null);
        expect(result.allowed).toBe(true);
      }
    });

    it('does not inject namespace for DM reads', () => {
      const result = evaluateToolCall(
        `${MCP}wf_list`,
        { namespace: 'some-ns' },
        null,
      );
      expect(result.allowed).toBe(true);
      if (result.allowed) {
        // No updatedInput — MCP server enforces access via JWT
        expect(result.updatedInput).toBeUndefined();
      }
    });

    it('blocks write tools in DM mode', () => {
      for (const tool of ['wf_apply', 'wf_run', 'wf_restart', 'wf_remove']) {
        const result = evaluateToolCall(`${MCP}${tool}`, {}, null);
        expect(result.allowed).toBe(false);
        if (!result.allowed) {
          expect(result.reason).toContain('enclave context');
        }
      }
    });

    it('blocks enclave_provision in DM mode', () => {
      const result = evaluateToolCall(
        `${MCP}enclave_provision`,
        { name: 'private' },
        null,
      );
      expect(result.allowed).toBe(false);
    });

    it('blocks ns_create in DM mode', () => {
      const result = evaluateToolCall(`${MCP}ns_create`, {}, null);
      expect(result.allowed).toBe(false);
    });

    it('blocks permissions_set in DM mode', () => {
      const result = evaluateToolCall(`${MCP}permissions_set`, {}, null);
      expect(result.allowed).toBe(false);
    });

    it('allows health tools in DM mode', () => {
      const result = evaluateToolCall(`${MCP}health_cluster_summary`, {}, null);
      expect(result.allowed).toBe(true);
    });
  });

  describe('non-tentacular tools', () => {
    it('allows non-MCP tools unconditionally', () => {
      const result = evaluateToolCall('Bash', { command: 'ls' }, 'my-enclave');
      expect(result.allowed).toBe(true);
    });

    it('allows kraken MCP tools', () => {
      const result = evaluateToolCall(
        'mcp__kraken__send_message',
        { text: 'hi' },
        'my-enclave',
      );
      expect(result.allowed).toBe(true);
    });
  });
});

describe('getAllowedTentacularTools', () => {
  it('returns scoped + always-allowed tools for enclave mode', () => {
    const tools = getAllowedTentacularTools('my-enclave');
    expect(tools).toContain(`${MCP}wf_list`);
    expect(tools).toContain(`${MCP}wf_apply`);
    expect(tools).toContain(`${MCP}wf_run`);
    expect(tools).toContain(`${MCP}enclave_info`);
    expect(tools).toContain(`${MCP}health_cluster_summary`);
    // Blocked tools should not appear
    expect(tools).not.toContain(`${MCP}ns_create`);
    expect(tools).not.toContain(`${MCP}ns_delete`);
    expect(tools).not.toContain(`${MCP}enclave_provision`);
    expect(tools).not.toContain(`${MCP}enclave_list`);
    expect(tools).not.toContain(`${MCP}audit_rbac`);
  });

  it('returns read-only tools for DM mode', () => {
    const tools = getAllowedTentacularTools(null);
    expect(tools).toContain(`${MCP}wf_list`);
    expect(tools).toContain(`${MCP}wf_describe`);
    expect(tools).toContain(`${MCP}enclave_list`);
    expect(tools).toContain(`${MCP}enclave_info`);
    // Write tools should not appear
    expect(tools).not.toContain(`${MCP}wf_apply`);
    expect(tools).not.toContain(`${MCP}wf_run`);
    expect(tools).not.toContain(`${MCP}wf_remove`);
    expect(tools).not.toContain(`${MCP}permissions_set`);
  });

  it('all enclave tools are prefixed', () => {
    const tools = getAllowedTentacularTools('x');
    for (const t of tools) {
      expect(t).toMatch(/^mcp__tentacular__/);
    }
  });
});
