/**
 * In-process agent manager for thekraken.
 * Replaces container-runner.ts: no Docker, no IPC files.
 * Uses @anthropic-ai/claude-agent-sdk query() directly in-process.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  query,
  HookCallback,
  PreCompactHookInput,
  PreToolUseHookInput,
  McpServerConfig,
} from '@anthropic-ai/claude-agent-sdk';

import {
  ASSISTANT_NAME,
  CLAUDE_MODEL,
  GROUPS_DIR,
  TENTACULAR_MCP_URL,
} from './config.js';
import { logger } from './logger.js';
import { RegisteredGroup } from './types.js';
import { evaluateToolCall, getAllowedTentacularTools } from './mcp-scope.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Points to compiled agent-tools.js (sibling of agent-manager.js in dist/)
const AGENT_TOOLS_PATH = path.join(__dirname, 'agent-tools.js');

export interface AgentInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  threadTs?: string;
  /** Per-user OIDC access token. When present, used as the Bearer token for tentacular-mcp. */
  userToken?: string;
  /** Per-user OIDC refresh token. Passed to tntc CLI via token cache file. */
  userRefreshToken?: string;
  /** Token expiry as ISO timestamp. Used for tntc token cache file. */
  userTokenExpiresAt?: string;
  /** User email from OIDC JWT. Used for tntc token cache file. */
  userEmail?: string;
  /** Pre-resolved context about the requesting user and channel. */
  userContext?: string;
  /** Verified enclave name from K8s (null = DM mode, read-only). */
  enclaveName?: string | null;
}

export interface AgentOutput {
  status: 'success' | 'error';
  result: string | null;
  newSessionId?: string;
  error?: string;
}

export interface AgentHandle {
  /** Send a follow-up message into the active query stream. */
  sendMessage(text: string): boolean;
  /** Signal the agent to wind down (ends the MessageStream). */
  close(): void;
}

// Re-export for use in ipc.ts and index.ts
export interface AvailableGroup {
  jid: string;
  name: string;
  lastActivity: string | null;
  isRegistered: boolean;
}

/**
 * Push-based async iterable for streaming user messages to the SDK.
 * Keeps isSingleUserTurn=false, which is required for agent teams subagents
 * to run to completion. A plain string prompt would set isSingleUserTurn=true
 * and kill subagents prematurely.
 */
class MessageStream {
  private queue: SDKUserMessage[] = [];
  private waiting: (() => void) | null = null;
  private done = false;

  push(text: string): void {
    this.queue.push({
      type: 'user',
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
      session_id: '',
    });
    this.waiting?.();
  }

  end(): void {
    this.done = true;
    this.waiting?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (true) {
      while (this.queue.length > 0) {
        yield this.queue.shift()!;
      }
      if (this.done) return;
      await new Promise<void>((r) => {
        this.waiting = r;
      });
      this.waiting = null;
    }
  }
}

interface SDKUserMessage {
  type: 'user';
  message: { role: 'user'; content: string };
  parent_tool_use_id: null;
  session_id: string;
}

interface SessionEntry {
  sessionId: string;
  fullPath: string;
  summary: string;
  firstPrompt: string;
}

interface SessionsIndex {
  entries: SessionEntry[];
}

interface ParsedMessage {
  role: 'user' | 'assistant';
  content: string;
}

function getSessionSummary(
  sessionId: string,
  transcriptPath: string,
): string | null {
  const projectDir = path.dirname(transcriptPath);
  const indexPath = path.join(projectDir, 'sessions-index.json');
  if (!fs.existsSync(indexPath)) return null;
  try {
    const index: SessionsIndex = JSON.parse(
      fs.readFileSync(indexPath, 'utf-8'),
    );
    const entry = index.entries.find((e) => e.sessionId === sessionId);
    return entry?.summary ?? null;
  } catch {
    return null;
  }
}

function sanitizeFilename(summary: string): string {
  return summary
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

function generateFallbackName(): string {
  const time = new Date();
  return `conversation-${time.getHours().toString().padStart(2, '0')}${time.getMinutes().toString().padStart(2, '0')}`;
}

function parseTranscript(content: string): ParsedMessage[] {
  const messages: ParsedMessage[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type === 'user' && entry.message?.content) {
        const text =
          typeof entry.message.content === 'string'
            ? entry.message.content
            : entry.message.content
                .map((c: { text?: string }) => c.text || '')
                .join('');
        if (text) messages.push({ role: 'user', content: text });
      } else if (entry.type === 'assistant' && entry.message?.content) {
        const textParts = entry.message.content
          .filter((c: { type: string }) => c.type === 'text')
          .map((c: { text: string }) => c.text);
        const text = textParts.join('');
        if (text) messages.push({ role: 'assistant', content: text });
      }
    } catch {
      // ignore malformed lines
    }
  }
  return messages;
}

function formatTranscriptMarkdown(
  messages: ParsedMessage[],
  title?: string | null,
  assistantName?: string,
): string {
  const now = new Date();
  const formatDateTime = (d: Date) =>
    d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });

  const lines: string[] = [];
  lines.push(`# ${title || 'Conversation'}`);
  lines.push('');
  lines.push(`Archived: ${formatDateTime(now)}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of messages) {
    const sender = msg.role === 'user' ? 'User' : assistantName || 'Assistant';
    const content =
      msg.content.length > 2000
        ? msg.content.slice(0, 2000) + '...'
        : msg.content;
    lines.push(`**${sender}**: ${content}`);
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * PreToolUse hook that enforces enclave scoping on all MCP tool calls.
 * In enclave mode: injects namespace, blocks cross-enclave access.
 * In DM mode (enclaveName=null): allows only read-only tools.
 */
function createEnclaveScopeHook(enclaveName: string | null): HookCallback {
  return async (input) => {
    const hookInput = input as PreToolUseHookInput;
    const toolName = hookInput.tool_name;
    const toolInput = (hookInput.tool_input ?? {}) as Record<string, unknown>;

    const decision = evaluateToolCall(toolName, toolInput, enclaveName);

    if (!decision.allowed) {
      logger.warn(
        { tool: toolName, enclave: enclaveName, reason: decision.reason },
        'Enclave scope: blocked tool call',
      );
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse' as const,
          permissionDecision: 'deny' as const,
          permissionDecisionReason: decision.reason,
        },
      };
    }

    if (decision.updatedInput) {
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse' as const,
          permissionDecision: 'allow' as const,
          updatedInput: decision.updatedInput,
        },
      };
    }

    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse' as const,
        permissionDecision: 'allow' as const,
      },
    };
  };
}

function createPreCompactHook(
  groupDir: string,
  assistantName?: string,
): HookCallback {
  return async (input) => {
    const preCompact = input as PreCompactHookInput;
    const transcriptPath = preCompact.transcript_path;
    const sessionId = preCompact.session_id;

    if (!transcriptPath || !fs.existsSync(transcriptPath)) return {};

    try {
      const content = fs.readFileSync(transcriptPath, 'utf-8');
      const messages = parseTranscript(content);
      if (messages.length === 0) return {};

      const summary = getSessionSummary(sessionId, transcriptPath);
      const name = summary ? sanitizeFilename(summary) : generateFallbackName();

      const conversationsDir = path.join(groupDir, 'conversations');
      fs.mkdirSync(conversationsDir, { recursive: true });

      const date = new Date().toISOString().split('T')[0];
      const filePath = path.join(conversationsDir, `${date}-${name}.md`);
      fs.writeFileSync(
        filePath,
        formatTranscriptMarkdown(messages, summary, assistantName),
      );
      logger.debug({ filePath }, 'Archived conversation transcript');

      try {
        const entries = fs.readdirSync(conversationsDir);
        if (entries.length > 100) {
          const filesWithMtime = entries.map((f) => {
            const fp = path.join(conversationsDir, f);
            return { name: fp, mtime: fs.statSync(fp).mtimeMs };
          });
          filesWithMtime.sort((a, b) => a.mtime - b.mtime);
          const toDelete = filesWithMtime.slice(0, filesWithMtime.length - 100);
          for (const { name: fp } of toDelete) {
            fs.unlinkSync(fp);
            logger.debug({ filePath: fp }, 'Deleted old conversation archive');
          }
        }
      } catch (retentionErr) {
        logger.warn({ retentionErr }, 'Conversation archive retention failed');
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to archive transcript');
    }
    return {};
  };
}

/**
 * Run the agent in-process for one conversation turn (or multi-turn via handle).
 *
 * onHandle is called synchronously before the query starts, providing a handle
 * for injecting follow-up messages and closing the stream.
 */
export async function runAgent(
  group: RegisteredGroup,
  input: AgentInput,
  onHandle: (handle: AgentHandle) => void,
  onOutput?: (output: AgentOutput) => Promise<void>,
): Promise<AgentOutput> {
  const groupDir = path.join(GROUPS_DIR, group.folder);
  const globalClaudeMdPath = path.join(GROUPS_DIR, 'global', 'CLAUDE.md');

  // Load global CLAUDE.md for non-main groups
  let globalClaudeMd: string | undefined;
  if (!input.isMain && fs.existsSync(globalClaudeMdPath)) {
    globalClaudeMd = fs.readFileSync(globalClaudeMdPath, 'utf-8');
  }

  const stream = new MessageStream();

  let prompt = input.prompt;
  if (input.isScheduledTask) {
    prompt = `[SCHEDULED TASK - The following message was sent automatically and is not coming directly from the user or group.]\n\n${prompt}`;
  }
  if (input.userContext) {
    prompt = `[CONTEXT]\n${input.userContext}\n[/CONTEXT]\n\n${prompt}`;
  }
  stream.push(prompt);

  // Expose handle before query starts so caller can wire up follow-up messages
  onHandle({
    sendMessage(text: string): boolean {
      if (stream['done']) return false;
      stream.push(text);
      return true;
    },
    close(): void {
      stream.end();
    },
  });

  let newSessionId: string | undefined;
  let lastAssistantUuid: string | undefined;
  let finalResult: string | null = null;
  let hadError = false;
  let errorMessage: string | undefined;

  const mcpServers: Record<string, McpServerConfig> = {
    kraken: {
      command: 'node',
      args: [AGENT_TOOLS_PATH],
      env: {
        KRAKEN_CHAT_JID: input.chatJid,
        KRAKEN_GROUP_FOLDER: input.groupFolder,
        KRAKEN_IS_MAIN: input.isMain ? '1' : '0',
        KRAKEN_THREAD_TS: input.threadTs || '',
      },
    },
  };

  if (TENTACULAR_MCP_URL) {
    const mcpHeaders: Record<string, string> = {};
    if (input.userToken) {
      mcpHeaders['Authorization'] = `Bearer ${input.userToken}`;
    }
    mcpServers['tentacular'] = {
      type: 'http' as const,
      url: TENTACULAR_MCP_URL,
      ...(Object.keys(mcpHeaders).length > 0 ? { headers: mcpHeaders } : {}),
    };
  }

  // Write tntc token cache so CLI can authenticate as the user.
  // This enables tntc deploy/scaffold commands without device auth flow.
  if (input.userToken) {
    const tokensDir = path.join(
      process.env.HOME || '/home/node',
      '.tentacular',
      'tokens',
    );
    fs.mkdirSync(tokensDir, { recursive: true });
    const tokenCache = {
      access_token: input.userToken,
      refresh_token: input.userRefreshToken || '',
      expires_at:
        input.userTokenExpiresAt ||
        new Date(Date.now() + 3600_000).toISOString(),
      email: input.userEmail || '',
    };
    fs.writeFileSync(
      path.join(tokensDir, 'default.json'),
      JSON.stringify(tokenCache),
      { mode: 0o600 },
    );
  }

  try {
    for await (const message of query({
      prompt: stream,
      options: {
        model: CLAUDE_MODEL,
        cwd: groupDir,
        maxTurns: 200, // prevent infinite tool-use loops
        resume: input.sessionId,
        resumeSessionAt: lastAssistantUuid,
        systemPrompt: globalClaudeMd
          ? {
              type: 'preset' as const,
              preset: 'claude_code' as const,
              append: globalClaudeMd,
            }
          : undefined,
        allowedTools: [
          'Bash',
          'Read',
          'Write',
          'Edit',
          'Glob',
          'Grep',
          'Task',
          'TaskOutput',
          'TaskStop',
          'TeamCreate',
          'TeamDelete',
          'SendMessage',
          'TodoWrite',
          'ToolSearch',
          'Skill',
          'NotebookEdit',
          'mcp__kraken__*',
          // Enclave-scoped: explicit tool list (no wildcard)
          ...getAllowedTentacularTools(input.enclaveName ?? null),
        ],
        env: {
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          NODE_PATH: process.env.NODE_PATH,
          ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
          TZ: process.env.TZ,
          // Transitive trust: pass user's OIDC tokens so tntc CLI
          // can authenticate as the user without device auth flow.
          ...(input.userToken ? { TNTC_ACCESS_TOKEN: input.userToken } : {}),
          ...(input.userRefreshToken
            ? { TNTC_REFRESH_TOKEN: input.userRefreshToken }
            : {}),
        } as Record<string, string | undefined>,
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        settingSources: ['project', 'user'],
        mcpServers,
        hooks: {
          PreToolUse: [
            {
              hooks: [createEnclaveScopeHook(input.enclaveName ?? null)],
            },
          ],
          PreCompact: [
            {
              hooks: [
                createPreCompactHook(
                  groupDir,
                  input.assistantName ?? ASSISTANT_NAME,
                ),
              ],
            },
          ],
        },
      },
    })) {
      if (message.type === 'system' && message.subtype === 'init') {
        newSessionId = message.session_id;
      }

      if (message.type === 'assistant' && 'uuid' in message) {
        lastAssistantUuid = (message as { uuid: string }).uuid;
      }

      if (message.type === 'result') {
        const textResult =
          'result' in message
            ? ((message as { result?: string }).result ?? null)
            : null;
        finalResult = textResult;

        const output: AgentOutput = {
          status: 'success',
          result: textResult,
          newSessionId,
        };
        if (onOutput) await onOutput(output);
      }
    }
  } catch (err) {
    hadError = true;
    errorMessage = err instanceof Error ? err.message : String(err);
    logger.error({ group: group.name, err }, 'Agent query error');
  }

  if (hadError) {
    return { status: 'error', result: null, newSessionId, error: errorMessage };
  }
  return { status: 'success', result: finalResult, newSessionId };
}
