import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleChannelEvent } from './channel-events.js';
import type { ChannelEvent } from './channel-events.js';

const ENCLAVE_NAME = 'my-enclave';
const BOT_USER_ID = 'U_BOT';
const OWNER_EMAIL = 'owner@example.com';
const MEMBER_EMAIL = 'alice@example.com';

function makeContext() {
  const mcpCall = vi.fn().mockResolvedValue({});
  const resolveEmail = vi.fn().mockResolvedValue(MEMBER_EMAIL);
  const getEnclaveInfo = vi.fn().mockResolvedValue({
    owner: OWNER_EMAIL,
    members: [MEMBER_EMAIL],
    status: 'active',
  });
  return { mcpCall, resolveEmail, getEnclaveInfo };
}

describe('handleChannelEvent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('member_joined', () => {
    it('logs visitor arrival, makes no MCP call', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'member_joined',
        channelId: 'C123',
        userId: 'U456',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });

    it('ignores bot joining', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'member_joined',
        channelId: 'C123',
        userId: BOT_USER_ID,
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });

    it('ignores event when no enclave name', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'member_joined',
        channelId: 'C123',
        userId: 'U456',
      };
      await handleChannelEvent(
        event,
        undefined,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });
  });

  describe('member_left', () => {
    it('calls enclave_sync with remove_members for enclave member', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'member_left',
        channelId: 'C123',
        userId: 'U_ALICE',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(resolveEmail).toHaveBeenCalledWith('U_ALICE');
      expect(mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: ENCLAVE_NAME,
        remove_members: [MEMBER_EMAIL],
      });
    });

    it('skips removal for visitor (email not in members list)', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      resolveEmail.mockResolvedValue('visitor@example.com');
      const event: ChannelEvent = {
        type: 'member_left',
        channelId: 'C123',
        userId: 'U_VISITOR',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });

    it('ignores bot leaving', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'member_left',
        channelId: 'C123',
        userId: BOT_USER_ID,
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });

    it('skips when email resolution fails', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      resolveEmail.mockResolvedValue(undefined);
      const event: ChannelEvent = {
        type: 'member_left',
        channelId: 'C123',
        userId: 'U_UNKNOWN',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });

    it('skips when enclave info not found', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      getEnclaveInfo.mockResolvedValue(undefined);
      const event: ChannelEvent = {
        type: 'member_left',
        channelId: 'C123',
        userId: 'U_ALICE',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });
  });

  describe('channel_archive', () => {
    it('calls enclave_sync with new_status frozen', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'channel_archive',
        channelId: 'C123',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: ENCLAVE_NAME,
        new_status: 'frozen',
      });
    });

    it('ignores when no enclave name', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'channel_archive',
        channelId: 'C123',
      };
      await handleChannelEvent(
        event,
        undefined,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });
  });

  describe('channel_rename', () => {
    it('calls enclave_sync with new_channel_name', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = {
        type: 'channel_rename',
        channelId: 'C123',
        newName: 'new-name',
      };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).toHaveBeenCalledWith('enclave_sync', {
        name: ENCLAVE_NAME,
        new_channel_name: 'new-name',
      });
    });

    it('skips when newName is missing', async () => {
      const { mcpCall, resolveEmail, getEnclaveInfo } = makeContext();
      const event: ChannelEvent = { type: 'channel_rename', channelId: 'C123' };
      await handleChannelEvent(
        event,
        ENCLAVE_NAME,
        resolveEmail,
        mcpCall,
        BOT_USER_ID,
        getEnclaveInfo,
      );
      expect(mcpCall).not.toHaveBeenCalled();
    });
  });
});
