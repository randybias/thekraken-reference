## MODIFIED Requirements

### Requirement: Slack channel extracts and propagates thread_ts
The Slack channel SHALL extract `thread_ts` from inbound Slack message events and include it in the NewMessage object passed to the onMessage callback. When replying, the channel SHALL use `thread_ts` in `chat.postMessage` to reply within the originating thread.

#### Scenario: Message in a thread
- **WHEN** a Slack message event has a `thread_ts` field
- **THEN** the NewMessage object SHALL include `thread_ts` set to the event's `thread_ts` value

#### Scenario: Message at channel level (no thread)
- **WHEN** a Slack message event has no `thread_ts` field
- **THEN** the NewMessage object SHALL have `thread_ts` as undefined

#### Scenario: Reply to a threaded message
- **WHEN** sendMessage is called with a thread_ts parameter
- **THEN** the Slack channel SHALL pass `thread_ts` to `chat.postMessage` so the reply appears in the thread

#### Scenario: Reply to a channel-level message
- **WHEN** sendMessage is called without a thread_ts parameter
- **THEN** the Slack channel SHALL post at channel level (no thread_ts in postMessage)
