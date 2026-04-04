import fs from 'fs';
import path from 'path';

import { createSlackChannel } from './channels/slack.js';
import { runAgent, AgentOutput, AvailableGroup } from './agent-manager.js';
import {
  ASSISTANT_NAME,
  AGENT_IDLE_TIMEOUT,
  POLL_INTERVAL,
  TIMEZONE,
  TRIGGER_PATTERN,
} from './config.js';
import {
  getAllChats,
  getAllRegisteredGroups,
  getAllSessions,
  getAllTasks,
  getMessagesSince,
  getNewMessages,
  getRouterState,
  getThreadMessagesSince,
  getThreadSession,
  hasThreadSession,
  hasOutboundInThread,
  clearThreadSessionIds,
  initDatabase,
  setRegisteredGroup,
  setRouterState,
  setSession,
  setThreadSession,
  touchThreadSession,
  storeChatMetadata,
  storeMessage,
} from './db.js';
import { GroupQueue } from './group-queue.js';
import { resolveGroupFolderPath } from './group-folder.js';
import { findChannel, formatMessages, formatOutbound } from './router.js';
import { startIpcWatcher } from './ipc.js';
import {
  isSenderAllowed,
  isTriggerAllowed,
  loadSenderAllowlist,
  shouldDropMessage,
} from './sender-allowlist.js';
import { startSchedulerLoop } from './task-scheduler.js';
import {
  startHealthServer,
  setSlackConnected,
  setHealthProbes,
  createHealthRoute,
} from './health.js';
import {
  initiateDeviceAuth,
  pollForToken,
  storeTokenForUser,
  getValidTokenForUser,
  DeviceAuthResponse,
} from './oidc.js';
import { getUserToken } from './db.js';
import { Channel, NewMessage, RegisteredGroup } from './types.js';
import { logger } from './logger.js';

// Re-export for backwards compatibility during refactor
export { escapeXml, formatMessages } from './router.js';

let lastTimestamp = '';
let sessions: Record<string, string> = {};

/**
 * Tracks Slack users who have an in-flight device auth poll.
 * Prevents launching duplicate auth flows for the same user.
 */
const pendingAuthUsers = new Set<string>();
let registeredGroups: Record<string, RegisteredGroup> = {};
let lastAgentTimestamp: Record<string, string> = {};
let messageLoopRunning = false;

const channels: Channel[] = [];
const queue = new GroupQueue();

function loadState(): void {
  lastTimestamp = getRouterState('last_timestamp') || '';
  const agentTs = getRouterState('last_agent_timestamp');
  try {
    lastAgentTimestamp = agentTs ? JSON.parse(agentTs) : {};
  } catch {
    logger.warn('Corrupted last_agent_timestamp in DB, resetting');
    lastAgentTimestamp = {};
  }
  sessions = getAllSessions();
  registeredGroups = getAllRegisteredGroups();
  logger.info(
    { groupCount: Object.keys(registeredGroups).length },
    'State loaded',
  );
}

function saveState(): void {
  setRouterState('last_timestamp', lastTimestamp);
  setRouterState('last_agent_timestamp', JSON.stringify(lastAgentTimestamp));
}

function registerGroup(jid: string, group: RegisteredGroup): void {
  let groupDir: string;
  try {
    groupDir = resolveGroupFolderPath(group.folder);
  } catch (err) {
    logger.warn(
      { jid, folder: group.folder, err },
      'Rejecting group registration with invalid folder',
    );
    return;
  }

  registeredGroups[jid] = group;
  setRegisteredGroup(jid, group);

  fs.mkdirSync(path.join(groupDir, 'logs'), { recursive: true });

  logger.info(
    { jid, name: group.name, folder: group.folder },
    'Group registered',
  );
}

export function getAvailableGroups(): AvailableGroup[] {
  const chats = getAllChats();
  const registeredJids = new Set(Object.keys(registeredGroups));

  return chats
    .filter((c) => c.jid !== '__group_sync__' && c.is_group)
    .map((c) => ({
      jid: c.jid,
      name: c.name,
      lastActivity: c.last_message_time,
      isRegistered: registeredJids.has(c.jid),
    }));
}

/** @internal - exported for testing */
export function _setRegisteredGroups(
  groups: Record<string, RegisteredGroup>,
): void {
  registeredGroups = groups;
}

// Separator that won't appear in Slack channel IDs or Slack timestamps
const THREAD_SEP = '|thread|';

/**
 * Returns the queue slot key for a given chat/thread.
 * Threads use `<chatJid>|thread|<thread_ts>` so they run concurrently with the channel slot.
 */
function queueKey(chatJid: string, threadTs?: string): string {
  return threadTs ? `${chatJid}${THREAD_SEP}${threadTs}` : chatJid;
}

async function processGroupMessages(slotKey: string): Promise<boolean> {
  // Decode chatJid and optional threadTs from the slot key
  const sepIdx = slotKey.indexOf(THREAD_SEP);
  const chatJid = sepIdx === -1 ? slotKey : slotKey.slice(0, sepIdx);
  const threadTs =
    sepIdx === -1 ? undefined : slotKey.slice(sepIdx + THREAD_SEP.length);

  const group = registeredGroups[chatJid];
  if (!group) return true;

  const channel = findChannel(channels, chatJid);
  if (!channel) {
    logger.warn({ chatJid }, 'No channel owns JID, skipping messages');
    return true;
  }

  const isMainGroup = group.isMain === true;

  // Determine cursor key and query strategy.
  // Synthetic threads (top-level messages given a thread_ts equal to their own ts)
  // are queried as channel-level messages since they have no thread_ts in the DB.
  const cursorKey = threadTs ? `${chatJid}:${threadTs}` : chatJid;
  const sinceTimestamp = lastAgentTimestamp[cursorKey] || '';

  // Query messages for this slot
  let missedMessages = threadTs
    ? getThreadMessagesSince(chatJid, threadTs, sinceTimestamp, ASSISTANT_NAME)
    : getMessagesSince(chatJid, sinceTimestamp, ASSISTANT_NAME);

  if (missedMessages.length === 0 && threadTs) {
    // Synthetic thread: the trigger message has no thread_ts in DB.
    // Query channel messages but filter to only this specific message.
    const allChannel = getMessagesSince(
      chatJid,
      sinceTimestamp,
      ASSISTANT_NAME,
    );
    missedMessages = allChannel.filter(
      (m) => m.id === `slack-${threadTs}` || m.thread_ts === threadTs,
    );
  }

  if (missedMessages.length === 0) return true;

  // Restart resilience: if we already sent a reply in this thread AFTER the
  // newest user message, we've already handled it — skip to avoid double-response.
  // Only applies on restart recovery, not to new messages arriving after our reply.
  const newestUserTs = missedMessages[missedMessages.length - 1].timestamp;
  if (threadTs && hasOutboundInThread(chatJid, threadTs, newestUserTs)) {
    lastAgentTimestamp[cursorKey] = newestUserTs;
    saveState();
    logger.debug(
      { chatJid, threadTs },
      'Already replied after latest user message, skipping (outbound tracking)',
    );
    return true;
  }

  // DMs (channel ID starts with D) always bypass the trigger — if someone
  // DMs the bot, they're obviously talking to it.
  const isDM = chatJid.startsWith('D');

  // Only skip the trigger check if: it's a DM, OR the bot is already
  // participating in a real Slack thread (has an existing session row).
  // Synthetic thread keys (top-level messages given their own ts) must
  // still pass the trigger in channels.
  const isRealThreadReply = missedMessages.some((m) => !!m.thread_ts);
  const botInThread =
    isRealThreadReply && hasThreadSession(`${chatJid}:${threadTs}`);
  if (
    !isMainGroup &&
    !isDM &&
    group.requiresTrigger !== false &&
    !botInThread
  ) {
    const allowlistCfg = loadSenderAllowlist();
    const hasTrigger = missedMessages.some(
      (m) =>
        TRIGGER_PATTERN.test(m.content.trim()) &&
        (m.is_from_me || isTriggerAllowed(chatJid, m.sender, allowlistCfg)),
    );
    if (!hasTrigger) return true;
  }

  const prompt = formatMessages(missedMessages, TIMEZONE);

  const previousCursor = lastAgentTimestamp[cursorKey] || '';
  // Cursor deferred until after successful processing — prevents message
  // loss if the pod is killed while runAgent() is in progress.

  // For top-level channel messages (no thread_ts), reply in a thread off the
  // first triggering message. DMs are flat conversation — no threading.
  const replyThreadTs = isDM
    ? undefined
    : (threadTs ??
      (missedMessages[0]?.id?.startsWith('slack-')
        ? missedMessages[0].id.slice(6)
        : undefined));

  logger.info(
    {
      group: group.name,
      messageCount: missedMessages.length,
      threadTs: replyThreadTs,
    },
    'Processing messages',
  );

  // Resolve session: threads have their own session, channels share group session
  const threadSessionKey = replyThreadTs
    ? `${chatJid}:${replyThreadTs}`
    : undefined;
  const sessionId = threadSessionKey
    ? getThreadSession(threadSessionKey)
    : sessions[group.folder];

  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      logger.debug(
        { group: group.name, threadTs },
        'Idle timeout, closing agent stream',
      );
      queue.closeAgent(slotKey);
    }, AGENT_IDLE_TIMEOUT);
  };

  // --- Per-user OIDC auth ---
  // Get the user's OIDC token for MCP server access. If no valid token exists,
  // initiate device auth flow so the user can authenticate. The agent operates
  // on behalf of the user using their token (transitive trust).
  const triggerMsg = missedMessages.find(
    (m) => !m.is_from_me && !m.is_bot_message,
  );
  const slackUserId = triggerMsg?.sender;

  let userToken: string | undefined;
  let userRefreshToken: string | undefined;
  let userTokenExpiresAt: string | undefined;
  if (slackUserId && slackUserId !== 'unknown') {
    let token: string | null = null;
    try {
      token = await getValidTokenForUser(slackUserId);
    } catch (err) {
      logger.warn({ slackUserId, err }, 'OIDC token check failed');
    }

    if (token !== null) {
      // Valid token — proceed (empty string means OIDC not configured)
      userToken = token || undefined;
      // Retrieve full token row for refresh_token and expiry (tntc CLI needs these)
      if (userToken) {
        const tokenRow = getUserToken(slackUserId);
        if (tokenRow) {
          userRefreshToken = tokenRow.refresh_token;
          userTokenExpiresAt = new Date(tokenRow.expires_at).toISOString();
        }
      }
    } else if (!pendingAuthUsers.has(slackUserId)) {
      // No valid token — initiate device auth flow
      pendingAuthUsers.add(slackUserId);
      logger.info({ slackUserId }, 'OIDC device auth required');

      initiateDeviceAuth()
        .then(async (flow: DeviceAuthResponse) => {
          const loginUrl =
            flow.verification_uri_complete ?? flow.verification_uri;
          const loginMsg =
            `To get started, I need you to log in.\n` +
            `Open this link and enter code *${flow.user_code}*:\n${loginUrl}\n` +
            `_(This link expires in ${Math.floor(flow.expires_in / 60)} minutes)_`;
          await channel.sendMessage(chatJid, loginMsg, replyThreadTs);

          const tokens = await pollForToken(
            flow.device_code,
            flow.interval,
            flow.expires_in,
          );
          storeTokenForUser(slackUserId, tokens);
          logger.info({ slackUserId }, 'OIDC auth complete, retrying');
          queue.enqueueMessageCheck(slotKey);
        })
        .catch((err) => {
          const msg =
            err instanceof Error && err.message.includes('deadline')
              ? 'Login timed out. Send your message again to get a new link.'
              : 'Login failed. Send your message again to retry.';
          logger.warn({ slackUserId, err }, 'OIDC device auth failed');
          channel.sendMessage(chatJid, msg, replyThreadTs).catch(() => {});
        })
        .finally(() => {
          pendingAuthUsers.delete(slackUserId);
        });

      // Cursor was never advanced — messages will retry after auth completes
      return true;
    } else {
      // Auth already in flight for this user — wait silently
      return true;
    }
  }
  // --- End OIDC auth ---

  // --- Start hook: acknowledge all directives ---
  // Always ACK non-question messages so the user knows we received it.
  // Questions and greetings get a lighter ACK; directives get a stronger one.
  const hasExistingSession = !!sessionId;
  if (!hasExistingSession) {
    const firstUserMsg = missedMessages.find(
      (m) => !m.is_from_me && !m.is_bot_message,
    );
    const text = firstUserMsg?.content.trim() || '';
    const looksLikeQuestion =
      /\?("|'|\s)*$/i.test(text) ||
      /^(what|why|how|is|are|can|does|where|when|who)\b/i.test(text);
    const looksLikeGreeting =
      /^(hi|hey|hello|yo|sup|good morning|good afternoon|good evening)\b/i.test(
        text,
      ) && text.length < 50;
    const looksLikeBuildRequest =
      !looksLikeQuestion &&
      /\b(build|create|set up|make|deploy|scaffold)\b/i.test(text);

    if (looksLikeBuildRequest) {
      await channel.sendMessage(
        chatJid,
        "On it! I'll set this up for you. This may take a few minutes — I'll keep you posted.",
        replyThreadTs,
      );
    } else if (!looksLikeGreeting) {
      await channel.sendMessage(
        chatJid,
        'Got it, working on this now.',
        replyThreadTs,
      );
    }
  }

  await channel.setTyping?.(chatJid, true);
  let hadError = false;
  let outputSentToUser = false;

  // Resolve user context for the agent (email, channel name)
  let userContext: string | undefined;
  let userEmail: string | undefined;
  if (slackUserId && slackUserId !== 'unknown') {
    const parts: string[] = [];
    parts.push(`Slack channel: #${group.name} (${chatJid})`);
    parts.push(`Enclave name: ${group.name}`);
    // Extract email from OIDC JWT access token (Keycloak includes email claim)
    if (userToken) {
      try {
        const payload = JSON.parse(
          Buffer.from(userToken.split('.')[1], 'base64url').toString(),
        );
        if (payload.email) {
          userEmail = payload.email;
          parts.push(`User email: ${userEmail}`);
        }
      } catch {
        // Not a valid JWT — skip email extraction
      }
    }
    // Fall back to Slack profile email if OIDC didn't provide one
    if (!userEmail) {
      const email = await channel.resolveUserEmail?.(slackUserId);
      if (email) {
        userEmail = email;
        parts.push(`User email: ${userEmail}`);
      }
    }
    parts.push(`User Slack ID: ${slackUserId}`);
    userContext = parts.join('\n');
  }

  const output = await runAgent(
    group,
    {
      prompt,
      sessionId,
      groupFolder: group.folder,
      chatJid,
      isMain: isMainGroup,
      assistantName: ASSISTANT_NAME,
      threadTs: replyThreadTs,
      userToken,
      userRefreshToken,
      userTokenExpiresAt,
      userEmail,
      userContext,
    },
    (handle) => {
      queue.registerHandle(slotKey, handle, group.folder);
    },
    async (result: AgentOutput) => {
      if (result.newSessionId) {
        if (threadSessionKey) {
          setThreadSession(threadSessionKey, result.newSessionId);
        } else {
          sessions[group.folder] = result.newSessionId;
          setSession(group.folder, result.newSessionId);
        }
      }

      if (result.result) {
        const raw = result.result;
        let text = raw.replace(/<internal>[\s\S]*?<\/internal>/g, '').trim();

        // --- Stop hook: filter infrastructure jargon ---
        // Replace common jargon terms with user-friendly alternatives.
        // This catches cases where the agent leaks jargon despite persona instructions.
        text = text
          .replace(/\bnamespace\b/gi, 'enclave')
          .replace(/\bnamespaces\b/gi, 'enclaves')
          .replace(/\bDAG\b/g, 'workflow')
          .replace(/\bthe pod\b/gi, 'the service')
          .replace(/\bpod is\b/gi, 'service is')
          .replace(/\bpod\b/gi, 'service')
          .replace(/\bcontainer image\b/gi, 'system image')
          .replace(/\bcontainer\b/gi, 'service')
          .replace(/\bcron expression\b/gi, 'schedule')
          .replace(/\bgVisor\b/gi, 'secure sandbox')
          .replace(/\brustfs\b/gi, 'storage')
          .replace(/\bwebhook\b/gi, 'system process')
          .replace(/\bConfigMap\b/gi, 'configuration')
          .replace(/\bconfigmap\b/gi, 'configuration')
          .replace(/\bSPIFFE\b/gi, 'security system')
          .replace(/\bCSI driver\b/gi, 'system driver')
          .replace(/`kubectl [^`]+`/g, '_(system command)_')
          .replace(/`tntc [^`]+`/g, '_(system command)_');

        logger.info(
          { group: group.name, threadTs },
          `Agent output: ${raw.length} chars`,
        );
        if (text) {
          await channel.sendMessage(chatJid, text, replyThreadTs);
          outputSentToUser = true;
        }
        resetIdleTimer();
      }

      if (result.status === 'success') {
        queue.notifyIdle(slotKey);
      }

      if (result.status === 'error') {
        hadError = true;
      }
    },
  );

  await channel.setTyping?.(chatJid, false);
  if (idleTimer) clearTimeout(idleTimer);

  if (output.newSessionId) {
    if (threadSessionKey) {
      setThreadSession(threadSessionKey, output.newSessionId);
    } else {
      sessions[group.folder] = output.newSessionId;
      setSession(group.folder, output.newSessionId);
    }
  }

  if (threadSessionKey) {
    touchThreadSession(threadSessionKey);
  }

  // Cursor advancement: only after runAgent() completes.
  // This ensures messages are reprocessed if the pod is killed mid-processing.
  const newestTs = missedMessages[missedMessages.length - 1].timestamp;

  if (output.status === 'error' || hadError) {
    // If the error is a stale session, clear it so the retry starts fresh
    if (output.error?.includes('No conversation found with session ID')) {
      logger.warn(
        { group: group.name, threadTs: replyThreadTs },
        'Stale session detected, clearing for fresh start',
      );
      if (threadSessionKey) {
        setThreadSession(threadSessionKey, '');
      } else {
        delete sessions[group.folder];
        setSession(group.folder, '');
      }
    }
    if (outputSentToUser) {
      // Output was sent — advance cursor to prevent duplicate responses
      lastAgentTimestamp[cursorKey] = newestTs;
      saveState();
      logger.warn(
        { group: group.name, threadTs: replyThreadTs },
        'Agent error after output was sent, advancing cursor to prevent duplicates',
      );
      return true;
    }
    // No output sent — cursor stays at previousCursor for automatic retry
    logger.warn(
      { group: group.name, threadTs: replyThreadTs },
      'Agent error with no output sent, cursor unchanged for retry',
    );
    return false;
  }

  // Success: advance cursor
  lastAgentTimestamp[cursorKey] = newestTs;
  saveState();
  return true;
}

async function startMessageLoop(): Promise<void> {
  if (messageLoopRunning) {
    logger.debug('Message loop already running, skipping duplicate start');
    return;
  }
  messageLoopRunning = true;

  logger.info(`thekraken running (trigger: @${ASSISTANT_NAME})`);

  while (true) {
    try {
      const jids = Object.keys(registeredGroups);
      const { messages, newTimestamp } = getNewMessages(
        jids,
        lastTimestamp,
        ASSISTANT_NAME,
      );

      if (messages.length > 0) {
        logger.info({ count: messages.length }, 'New messages');

        lastTimestamp = newTimestamp;
        saveState();

        // Group by slot key: threads use thread_ts, top-level messages use
        // their own Slack ts as a synthetic thread (so each triggered
        // conversation gets its own agent session and reply thread).
        const messagesBySlot = new Map<string, NewMessage[]>();
        for (const msg of messages) {
          let slotThreadTs = msg.thread_ts;
          if (!slotThreadTs && msg.id?.startsWith('slack-')) {
            // Top-level message: use its own ts as thread key so each
            // trigger starts a fresh conversation thread
            slotThreadTs = msg.id.slice(6);
          }
          const slot = queueKey(msg.chat_jid, slotThreadTs);
          const existing = messagesBySlot.get(slot);
          if (existing) {
            existing.push(msg);
          } else {
            messagesBySlot.set(slot, [msg]);
          }
        }

        for (const [slot, slotMessages] of messagesBySlot) {
          const sepIdx = slot.indexOf(THREAD_SEP);
          const chatJid = sepIdx === -1 ? slot : slot.slice(0, sepIdx);
          const threadTs =
            sepIdx === -1 ? undefined : slot.slice(sepIdx + THREAD_SEP.length);

          const group = registeredGroups[chatJid];
          if (!group) continue;

          const channel = findChannel(channels, chatJid);
          if (!channel) {
            logger.warn({ chatJid }, 'No channel owns JID, skipping messages');
            continue;
          }

          const isMainGroup = group.isMain === true;
          const isDM = chatJid.startsWith('D');
          const isRealThreadReply = slotMessages.some((m) => !!m.thread_ts);
          const botInThread =
            isRealThreadReply && hasThreadSession(`${chatJid}:${threadTs}`);
          const needsTrigger =
            !isMainGroup &&
            !isDM &&
            group.requiresTrigger !== false &&
            !botInThread;

          if (needsTrigger) {
            const allowlistCfg = loadSenderAllowlist();
            const hasTrigger = slotMessages.some(
              (m) =>
                TRIGGER_PATTERN.test(m.content.trim()) &&
                (m.is_from_me ||
                  isTriggerAllowed(chatJid, m.sender, allowlistCfg)),
            );
            if (!hasTrigger) continue;
          }

          const cursorKey = threadTs ? `${chatJid}:${threadTs}` : chatJid;
          // Use slotMessages directly — they're already the right messages
          // for this slot. No need to re-query (avoids synthetic thread
          // mismatch where thread_ts isn't in the DB).
          const messagesToSend = slotMessages;
          const formatted = formatMessages(messagesToSend, TIMEZONE);

          if (queue.sendMessage(slot, formatted)) {
            logger.debug(
              { chatJid, threadTs, count: messagesToSend.length },
              'Piped messages to active agent',
            );
            lastAgentTimestamp[cursorKey] =
              messagesToSend[messagesToSend.length - 1].timestamp;
            saveState();
            channel
              .setTyping?.(chatJid, true)
              ?.catch((err) =>
                logger.warn({ chatJid, err }, 'Failed to set typing indicator'),
              );
          } else {
            queue.enqueueMessageCheck(slot);
          }
        }
      }
    } catch (err) {
      logger.error({ err }, 'Error in message loop');
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL));
  }
}

function recoverPendingMessages(): void {
  // Claude sessions now persist across restarts via ~/.claude on PVC.
  // Keep thread session IDs so we can resume conversations.
  // Clear in-memory session map (will be re-populated from DB on demand).
  for (const folder of Object.keys(sessions)) {
    delete sessions[folder];
  }

  // Only recover recent messages (last 10 minutes). Older messages are stale
  // and would flood the queue with slots that almost never match a trigger.
  const recoverySince = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  for (const [chatJid] of Object.entries(registeredGroups)) {
    // Use the later of the stored cursor and the 10-min cutoff
    const storedCursor = lastAgentTimestamp[chatJid] || '';
    const sinceTimestamp =
      storedCursor > recoverySince ? storedCursor : recoverySince;
    const pending = getMessagesSince(chatJid, sinceTimestamp, ASSISTANT_NAME);
    if (pending.length === 0) continue;

    // Group by slot — same logic as the message loop
    const slots = new Set<string>();
    for (const msg of pending) {
      let slotThreadTs = msg.thread_ts;
      if (!slotThreadTs && msg.id?.startsWith('slack-')) {
        slotThreadTs = msg.id.slice(6);
      }
      slots.add(queueKey(chatJid, slotThreadTs));
    }

    logger.info(
      { group: chatJid, pendingCount: pending.length, slots: slots.size },
      'Recovery: found unprocessed messages, enqueuing slots',
    );

    for (const slot of slots) {
      // Restart resilience: skip slots where we already replied to avoid
      // double-responding after a pod restart.
      const slotSepIdx = slot.indexOf(THREAD_SEP);
      const slotThreadTs =
        slotSepIdx === -1
          ? undefined
          : slot.slice(slotSepIdx + THREAD_SEP.length);
      const slotMessages = pending.filter((m) => {
        const mThreadTs =
          m.thread_ts ??
          (m.id?.startsWith('slack-') ? m.id.slice(6) : undefined);
        return mThreadTs === slotThreadTs;
      });
      const newestSlotTs =
        slotMessages.length > 0
          ? slotMessages[slotMessages.length - 1].timestamp
          : undefined;
      if (
        slotThreadTs &&
        newestSlotTs &&
        hasOutboundInThread(chatJid, slotThreadTs, newestSlotTs)
      ) {
        const cursorKey = `${chatJid}:${slotThreadTs}`;
        if (newestSlotTs) {
          lastAgentTimestamp[cursorKey] = newestSlotTs;
        }
        saveState();
        logger.debug(
          { chatJid, slotThreadTs },
          'Recovery: already replied in thread, advancing cursor and skipping',
        );
        continue;
      }
      queue.enqueueMessageCheck(slot);
    }
  }
}

async function main(): Promise<void> {
  const slackMode = process.env.SLACK_MODE || 'http';
  if (slackMode !== 'http') {
    startHealthServer();
  }
  initDatabase();
  logger.info('Database initialized');
  loadState();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutdown signal received');
    setSlackConnected(false);
    await queue.shutdown(10000);
    for (const ch of channels) await ch.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  const channelOpts = {
    onMessage: (chatJid: string, msg: NewMessage) => {
      // Auto-register unknown channels using the default group folder
      if (
        !msg.is_from_me &&
        !msg.is_bot_message &&
        !registeredGroups[chatJid]
      ) {
        registerGroup(chatJid, {
          name: chatJid,
          folder: 'default',
          trigger: `@${ASSISTANT_NAME}`,
          added_at: new Date().toISOString(),
          requiresTrigger: true,
        });
        logger.info({ chatJid }, 'Auto-registered channel');
      }
      if (!msg.is_from_me && !msg.is_bot_message && registeredGroups[chatJid]) {
        const cfg = loadSenderAllowlist();
        if (
          shouldDropMessage(chatJid, cfg) &&
          !isSenderAllowed(chatJid, msg.sender, cfg)
        ) {
          if (cfg.logDenied) {
            logger.debug(
              { chatJid, sender: msg.sender },
              'sender-allowlist: dropping message (drop mode)',
            );
          }
          return;
        }
      }
      storeMessage(msg);
    },
    knownChannelIds: Object.keys(registeredGroups),
    healthRoute: slackMode === 'http' ? createHealthRoute() : undefined,
    onChatMetadata: (
      chatJid: string,
      timestamp: string,
      name?: string,
      channel?: string,
      isGroup?: boolean,
    ) => storeChatMetadata(chatJid, timestamp, name, channel, isGroup),
  };

  const slackChannel = createSlackChannel(channelOpts);
  channels.push(slackChannel);
  await slackChannel.connect();
  setSlackConnected(true);
  setHealthProbes(() => slackChannel.lastEventTime());
  logger.info('Slack channel connected');

  // Discover all channels the bot is a member of and register any missing ones
  try {
    const discovered = await slackChannel.discoverChannels();
    let registered = 0;
    for (const ch of discovered) {
      if (!registeredGroups[ch.id]) {
        registerGroup(ch.id, {
          name: ch.name,
          folder: 'default',
          trigger: `@${ASSISTANT_NAME}`,
          added_at: new Date().toISOString(),
          requiresTrigger: ch.type !== 'dm',
        });
        registered++;
      }
    }
    logger.info(
      { discovered: discovered.length, registered },
      'Channel discovery complete',
    );
  } catch (err) {
    logger.warn({ err }, 'Channel discovery failed (non-fatal)');
  }

  startSchedulerLoop({
    registeredGroups: () => registeredGroups,
    getSessions: () => sessions,
    queue,
    onProcess: (_groupJid, _proc, _containerName, _groupFolder) => {
      // No-op: task-scheduler registers process handles; agent-manager handles sessions internally
    },
    sendMessage: async (jid, rawText) => {
      const channel = findChannel(channels, jid);
      if (!channel) {
        logger.warn({ jid }, 'No channel owns JID, cannot send message');
        return;
      }
      const text = formatOutbound(rawText);
      if (text) await channel.sendMessage(jid, text);
    },
  });

  startIpcWatcher({
    sendMessage: (jid, text, threadTs) => {
      const channel = findChannel(channels, jid);
      if (!channel) throw new Error(`No channel for JID: ${jid}`);
      return channel.sendMessage(jid, text, threadTs);
    },
    registeredGroups: () => registeredGroups,
    registerGroup,
    syncGroups: async (_force: boolean) => {
      // Slack channels are registered via IPC register_group, no sync needed
    },
    getAvailableGroups,
    writeGroupsSnapshot: (_gf, _im, _ag, _rj) => {
      // Not needed for Slack-only bot
    },
    onTasksChanged: () => {
      const tasks = getAllTasks();
      const taskRows = tasks.map((t) => ({
        id: t.id,
        groupFolder: t.group_folder,
        prompt: t.prompt,
        schedule_type: t.schedule_type,
        schedule_value: t.schedule_value,
        status: t.status,
        next_run: t.next_run,
      }));
      for (const group of Object.values(registeredGroups)) {
        const tasksFile = path.join(
          process.cwd(),
          'data',
          'ipc',
          group.folder,
          'current_tasks.json',
        );
        try {
          fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
          fs.writeFileSync(tasksFile, JSON.stringify(taskRows, null, 2));
        } catch (err) {
          logger.warn(
            { err, group: group.folder },
            'Failed to write tasks snapshot',
          );
        }
      }
    },
  });

  queue.setProcessMessagesFn(processGroupMessages);
  recoverPendingMessages();
  startMessageLoop().catch((err) => {
    logger.fatal({ err }, 'Message loop crashed unexpectedly');
    process.exit(1);
  });
}

const isDirectRun =
  process.argv[1] &&
  new URL(import.meta.url).pathname ===
    new URL(`file://${process.argv[1]}`).pathname;

if (isDirectRun) {
  main().catch((err) => {
    logger.error({ err }, 'Failed to start thekraken');
    process.exit(1);
  });
}
