import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  handleShowPrompts,
  handleShowPrompt,
  handleShowTemplates,
  handleShowTemplate,
} from './prompts.js';
import type { CommandContext } from './router.js';

function makeCtx(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    chatJid: 'C123',
    senderEmail: 'user@test.com',
    senderSlackId: 'U123',
    enclaveName: 'test-enclave',
    mcpCall: vi.fn(),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    resolveEmail: vi.fn(),
    invalidateCache: vi.fn(),
    ...overrides,
  };
}

const samplePrompt = {
  node: 'analyze',
  name: 'analysis-prompt',
  description: 'Analyzes data',
  model: 'claude-sonnet-4-5',
  system_prompt: 'You are an analyst.',
  user_prompt_template: '{{input.query}}',
  tools: [{ name: 'calculate', description: 'Run a calculation' }],
};

const sampleTemplate = {
  node: 'report',
  name: 'report-template',
  description: 'Weekly report format',
  format: 'markdown',
  template: '# {{title}}\n\n{{body}}',
};

describe('handleShowPrompts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists workflows with prompt counts', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({ workflows: [{ name: 'my-wf' }] })
        .mockResolvedValueOnce({ prompts: [samplePrompt], templates: [] }),
    });

    await handleShowPrompts([], ctx);

    expect(ctx.sendMessage).toHaveBeenCalledOnce();
    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('my-wf');
    expect(msg).toContain('1 prompt');
  });

  it('shows prompts for a specific workflow', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        prompts: [samplePrompt],
        templates: [],
      }),
    });

    await handleShowPrompts(['my-wf'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('analysis-prompt');
    expect(msg).toContain('analyze');
    expect(msg).toContain('claude-sonnet-4-5');
    expect(msg).toContain('1 tool');
  });

  it('handles workflow with no prompts', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ prompts: [], templates: [] }),
    });

    await handleShowPrompts(['empty-wf'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('no prompt metadata');
  });

  it('handles workflow not found', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockRejectedValue(new Error('not found')),
    });

    await handleShowPrompts(['missing'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('not found');
  });

  it('handles no workflows in enclave', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ workflows: [] }),
    });

    await handleShowPrompts([], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('No workflows');
  });
});

describe('handleShowPrompt', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows full prompt details', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        prompts: [samplePrompt],
      }),
    });

    await handleShowPrompt(['my-wf', 'analysis-prompt'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('analysis-prompt');
    expect(msg).toContain('You are an analyst.');
    expect(msg).toContain('claude-sonnet-4-5');
    expect(msg).toContain('calculate');
    expect(msg).toContain('{{input.query}}');
  });

  it('finds prompt by node name', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        prompts: [samplePrompt],
      }),
    });

    await handleShowPrompt(['my-wf', 'analyze'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('analysis-prompt');
  });

  it('shows usage when args missing', async () => {
    const ctx = makeCtx();

    await handleShowPrompt([], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('Usage');
  });

  it('shows available prompts when name not found', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        prompts: [samplePrompt],
      }),
    });

    await handleShowPrompt(['my-wf', 'nonexistent'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('No prompt named');
    expect(msg).toContain('analysis-prompt');
  });

  it('truncates very long prompts', async () => {
    const longPrompt = {
      ...samplePrompt,
      system_prompt: 'x'.repeat(4000),
    };
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({ prompts: [longPrompt] }),
    });

    await handleShowPrompt(['my-wf', 'analysis-prompt'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('truncated');
    expect(msg.length).toBeLessThan(4500);
  });
});

describe('handleShowTemplates', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists workflows with template counts', async () => {
    const ctx = makeCtx({
      mcpCall: vi
        .fn()
        .mockResolvedValueOnce({ workflows: [{ name: 'my-wf' }] })
        .mockResolvedValueOnce({ prompts: [], templates: [sampleTemplate] }),
    });

    await handleShowTemplates([], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('my-wf');
    expect(msg).toContain('1 template');
  });

  it('shows templates for a specific workflow', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        prompts: [],
        templates: [sampleTemplate],
      }),
    });

    await handleShowTemplates(['my-wf'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('report-template');
    expect(msg).toContain('report');
    expect(msg).toContain('markdown');
  });
});

describe('handleShowTemplate', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows full template details', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        templates: [sampleTemplate],
      }),
    });

    await handleShowTemplate(['my-wf', 'report-template'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('report-template');
    expect(msg).toContain('markdown');
    expect(msg).toContain('{{title}}');
    expect(msg).toContain('{{body}}');
  });

  it('finds template by node name', async () => {
    const ctx = makeCtx({
      mcpCall: vi.fn().mockResolvedValue({
        templates: [sampleTemplate],
      }),
    });

    await handleShowTemplate(['my-wf', 'report'], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('report-template');
  });

  it('shows usage when args missing', async () => {
    const ctx = makeCtx();

    await handleShowTemplate([], ctx);

    const msg = (ctx.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(msg).toContain('Usage');
  });
});
