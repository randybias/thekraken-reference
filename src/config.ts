import os from 'os';
import path from 'path';

import { readEnvFile } from './env.js';

// Read config values from .env (falls back to process.env).
const envConfig = readEnvFile(['ASSISTANT_NAME', 'TENTACULAR_MCP_URL']);

export const ASSISTANT_NAME =
  process.env.ASSISTANT_NAME || envConfig.ASSISTANT_NAME || 'Kraken';
export const POLL_INTERVAL = 2000;
export const SCHEDULER_POLL_INTERVAL = 60000;
export const IPC_POLL_INTERVAL = 1000;

// Absolute paths
const PROJECT_ROOT = process.cwd();
const _HOME_DIR = process.env.HOME || os.homedir();

export const STORE_DIR = path.resolve(PROJECT_ROOT, 'store');
export const GROUPS_DIR = path.resolve(PROJECT_ROOT, 'groups');
export const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');
export const SENDER_ALLOWLIST_PATH = path.join(
  DATA_DIR,
  '.config',
  'thekraken',
  'sender-allowlist.json',
);

// Agent (in-process SDK) config — replaces container config
export const AGENT_TIMEOUT = parseInt(
  process.env.AGENT_TIMEOUT || '1800000',
  10,
); // 30min default
export const AGENT_IDLE_TIMEOUT = parseInt(
  process.env.AGENT_IDLE_TIMEOUT || '60000',
  10,
); // 60s default — prevents slot exhaustion under MAX_CONCURRENT_AGENTS
export const MAX_CONCURRENT_AGENTS = Math.max(
  1,
  parseInt(process.env.MAX_CONCURRENT_AGENTS || '30', 10) || 30,
);

// Tentacular MCP server
export const TENTACULAR_MCP_URL =
  process.env.TENTACULAR_MCP_URL || envConfig.TENTACULAR_MCP_URL || '';

// Chroma UI base URL (fallback when MCP platform_config is unavailable)
export const CHROMA_BASE_URL = process.env.CHROMA_BASE_URL || '';

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const TRIGGER_PATTERN = new RegExp(
  `^@${escapeRegex(ASSISTANT_NAME)}\\b`,
  'i',
);

// Timezone for scheduled tasks (cron expressions, etc.)
// Uses system timezone by default
export const TIMEZONE =
  process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

// Authz / enclave lifecycle config
export const AUTHZ_ENABLED = process.env.AUTHZ_ENABLED !== 'false'; // default: true
export const AUTHZ_CACHE_TTL_MS = parseInt(
  process.env.AUTHZ_CACHE_TTL_MS || '60000',
  10,
);

// Claude model for agent queries (SDK alias or full model ID)
// Defaults to 'sonnet'. Override with CLAUDE_MODEL env var.
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'sonnet';

// Drift detection config
export const DRIFT_DETECTION_INTERVAL_MS = parseInt(
  process.env.DRIFT_DETECTION_INTERVAL_MS || '300000',
  10,
); // default: 5 minutes
export const DRIFT_MAX_CHANNELS_PER_CYCLE = parseInt(
  process.env.DRIFT_MAX_CHANNELS_PER_CYCLE || '5',
  10,
);
