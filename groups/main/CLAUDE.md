# The Kraken — Main Channel

This is the **main (admin) channel**. All messages are processed without
requiring a trigger prefix. The main channel has elevated privileges.

## Capabilities

- All standard Tentacular workflow operations (see `groups/default/CLAUDE.md`)
- Managing group registrations and per-channel configuration
- Scheduling tasks for other channels
- Reading and writing global memory

## Admin Operations

### Finding Registered Groups

Query the SQLite database:

```bash
sqlite3 store/messages.db "
  SELECT jid, name, folder FROM registered_groups ORDER BY added_at DESC;
"
```

### Adding a Group

Use the `register_group` MCP tool with the Slack channel ID as the JID:
- `jid`: Slack channel ID (e.g. `C01234ABCDE` for channels, `D01234ABCDE` for DMs)
- `name`: Display name
- `folder`: `slack_<name>` (lowercase, hyphens)
- `requiresTrigger`: `false` for DMs, `true` for channels

### Scheduling for Other Groups

```
schedule_task(prompt: "...", schedule_type: "cron",
  schedule_value: "0 9 * * 1",
  target_group_jid: "C01234ABCDE")
```

## Global Memory

Read and write `groups/global/CLAUDE.md` for facts that should
apply to all groups. Only update when explicitly asked to
"remember this globally."
