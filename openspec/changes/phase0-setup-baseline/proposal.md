## Why

The thekraken2 worktree is a fresh NanoClaw clone with no channels registered. Before any SDK pivot work can begin, the Slack channel must be ported from thekraken, dependencies installed, and .env configured so the bot can connect to Slack Socket Mode.

## What Changes

- Port `src/channels/slack.ts` from thekraken (direct Slack channel, not the NanoClaw registry pattern)
- Register Slack channel in `src/channels/index.ts` barrel file
- Add `@slack/bolt` dependency to package.json
- Update `.env.example` with `SLACK_BOT_TOKEN` and `SLACK_APP_TOKEN`
- Update `src/config.ts` to remove NanoClaw-specific config (OneCLI, ASSISTANT_NAME, trigger pattern) and add Tentacular config (MCP URL/token)
- Strip unused NanoClaw channel placeholders (discord, gmail, telegram, whatsapp comments) from barrel
- Verify `npm install` succeeds and `npm run build` compiles

## Capabilities

### New Capabilities
- `slack-channel`: Slack Socket Mode integration using @slack/bolt — connect, receive messages, send replies, resolve user display names
- `env-config`: Environment variable configuration for Slack tokens and Tentacular MCP connection

### Modified Capabilities
<!-- No existing specs to modify — this is a greenfield setup -->

## Impact

- **Dependencies**: adds `@slack/bolt` to package.json
- **Code**: new `src/channels/slack.ts`, modified `src/channels/index.ts`, modified `src/config.ts`, modified `.env.example`
- **Runtime**: bot can connect to Slack workspace via Socket Mode after this phase
- **No breaking changes**: this is additive setup on a fresh clone
