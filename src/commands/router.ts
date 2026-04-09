/**
 * Command router for @kraken owner commands.
 *
 * Commands are detected BEFORE authz check and agent routing.
 * They are handled synchronously and never sent to the agent.
 *
 * Recognized commands:
 *   @kraken add @user as member
 *   @kraken remove @user
 *   @kraken members
 *   @kraken whoami
 *   @kraken set mode <preset>
 *   @kraken show prompts [workflow]
 *   @kraken show prompt <workflow> <name>
 *   @kraken show templates [workflow]
 *   @kraken show template <workflow> <name>
 */

import {
  handleAddMember,
  handleRemoveMember,
  handleListMembers,
} from './membership.js';
import { handleWhoami } from './whoami.js';
import { handleSetMode } from './mode.js';
import {
  handleShowPrompts,
  handleShowPrompt,
  handleShowTemplates,
  handleShowTemplate,
} from './prompts.js';
import { logger } from '../logger.js';

export interface CommandContext {
  chatJid: string;
  threadTs?: string;
  senderEmail: string;
  senderSlackId: string;
  enclaveName: string;
  mcpCall: (tool: string, params: Record<string, unknown>) => Promise<unknown>;
  sendMessage: (text: string) => Promise<void>;
  resolveEmail: (userId: string) => Promise<string | undefined>;
  invalidateCache: (enclaveName: string) => void;
}

interface ParsedCommand {
  command: string;
  args: string[];
  rawArgs: string;
}

/**
 * Extract Slack user IDs from mention syntax <@U12345>.
 */
export function extractSlackUserIds(text: string): string[] {
  return [...text.matchAll(/<@([A-Z0-9_]+)>/gi)].map((m) => m[1]);
}

/**
 * Parse a @kraken command from message text.
 * Handles both direct mention (@kraken) and bot mention (<@BOTID>) formats.
 */
function parseCommand(text: string): ParsedCommand | null {
  // Strip ONLY the leading bot mention prefix and leading/trailing whitespace.
  // We use a single replacement to remove only the first mention (the bot),
  // not subsequent user mentions in the args (e.g., <@U_ALICE>).
  // Handles both <@BOTID> format and @kraken/@Kraken text format
  const cleaned = text
    .replace(/^(<@[A-Z0-9_]+>)\s*/i, '') // strip leading bot mention
    .replace(/^@(?:kraken)\s*/i, '') // strip @kraken prefix
    .trim();

  // Match command patterns
  const match = cleaned.match(
    /^(add|remove|members|whoami|set\s+mode|who(?:'s|'s|\s+is|\s+are|am\s+i)?|list\s+members?|make|show\s+prompts?|show\s+templates?)\s*(.*)/i,
  );

  if (!match) return null;

  const rawCommand = match[1].toLowerCase().trim();
  const rawArgs = match[2].trim();
  const args = rawArgs.split(/\s+/).filter(Boolean);

  // Normalize command variants
  let command = rawCommand.replace(/\s+/g, '-');

  // Natural language aliases
  if (/^who(?:'s|'s|\s+is|\s+are|am\s+i)/.test(command)) command = 'whoami';
  if (/^list-members?$/.test(command)) command = 'members';
  if (/^make$/.test(command)) {
    // "make @user a member" → add
    command = 'add';
  }
  // Normalize "show prompts" vs "show prompt" (singular = detail view)
  if (/^show-prompts$/.test(command)) command = 'show-prompts';
  if (/^show-prompt$/.test(command)) command = 'show-prompt';
  if (/^show-templates$/.test(command)) command = 'show-templates';
  if (/^show-template$/.test(command)) command = 'show-template';

  return { command, args, rawArgs };
}

/**
 * Check if a message text is addressed to the bot as a command.
 * Returns true if the text starts with a bot mention or @kraken.
 */
function isKrakenCommand(text: string): boolean {
  const trimmed = text.trim();
  return /^<@[A-Z0-9_]+>/i.test(trimmed) || /^@kraken\b/i.test(trimmed);
}

/**
 * Handle a @kraken command if the text is a recognized command.
 * Returns true if the text was a command (handled or rejected).
 * Returns false if the text is not a command and should go to the agent.
 */
export async function handleCommand(
  text: string,
  ctx: CommandContext,
): Promise<boolean> {
  if (!isKrakenCommand(text)) return false;

  const parsed = parseCommand(text);
  if (!parsed) return false;

  logger.info(
    {
      command: parsed.command,
      enclaveName: ctx.enclaveName,
      sender: ctx.senderEmail,
    },
    'command: dispatching',
  );

  try {
    switch (parsed.command) {
      case 'add':
        await handleAddMember(parsed.rawArgs, ctx);
        break;

      case 'remove':
        await handleRemoveMember(parsed.rawArgs, ctx);
        break;

      case 'members':
        await handleListMembers(ctx);
        break;

      case 'whoami':
        await handleWhoami(ctx);
        break;

      case 'set-mode':
        await handleSetMode(parsed.args, ctx);
        break;

      case 'show-prompts':
        await handleShowPrompts(parsed.args, ctx);
        break;

      case 'show-prompt':
        await handleShowPrompt(parsed.args, ctx);
        break;

      case 'show-templates':
        await handleShowTemplates(parsed.args, ctx);
        break;

      case 'show-template':
        await handleShowTemplate(parsed.args, ctx);
        break;

      default:
        logger.debug(
          { command: parsed.command },
          'command: unrecognized, not handling',
        );
        return false;
    }
  } catch (err) {
    logger.error({ command: parsed.command, err }, 'command: unhandled error');
    await ctx.sendMessage(
      'Something went wrong processing your command. Please try again.',
    );
  }

  return true;
}
