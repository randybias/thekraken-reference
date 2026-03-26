# Workspace Abstraction Design Document

## Status: Draft / Proposal

## 1. Executive Summary

The Tentacular platform currently requires users to manage four separate but related concepts: K8s namespaces, Slack channels, IdP groups, and per-tentacle exoskeleton services. These concepts are disconnected in the code and in the user experience. This document proposes a **Workspace** abstraction that unifies them into a single entity, dramatically simplifying The Kraken's UX and the platform's collaboration model.

The key insight: from the user's perspective, a Slack channel where people work together on automated workflows IS already a workspace. The platform just does not recognize it as one.

## 2. Core Definition

```
Workspace = {
  id:            string           // deterministic: "ws-<slack_channel_id>"
  name:          string           // human-friendly, from Slack channel name
  slack_channel: string           // Slack channel ID (e.g., "C08XXXXXXX")
  namespace:     string           // K8s namespace (e.g., "ws-c08xxxxxxx")
  group:         string           // permission group for this workspace
  owner:         string           // OIDC email of creator
  members:       string[]         // OIDC emails of workspace members
  exo_services:  ExoServiceSet    // shared exoskeleton services
  created_at:    string
}
```

**Identity resolution**: workspace_id = "ws-" + slack_channel_id.toLowerCase(). This is stable and reversible. Given a channel, you find the workspace. Given a namespace, you find the channel.

## 3. The UX Impact

**Before (current)**:
```
User: "Build me a competitor price monitor"
Kraken: "Which namespace should I deploy to?"
User: "...what?"
```

**After (with workspaces)**:
```
User: "Build me a competitor price monitor"
Kraken: *workspace exists for this channel, user is a member*
Kraken: "On it! How often should I check?"
```

The Kraken no longer needs to ask about namespaces, permissions, or groups. The channel IS the workspace.

## 4. Exoskeleton Scoping (Hybrid Approach)

**Recommendation: shared infrastructure, logical isolation per tentacle**

| Service | Workspace Level | Tentacle Level | Rationale |
|---------|----------------|----------------|-----------|
| Postgres | One database per workspace | One schema per tentacle | Schemas isolate without connection overhead. Cross-tentacle queries possible. |
| RustFS/S3 | One bucket per workspace | One prefix per tentacle | Prefix isolation is S3-native. Cross-tentacle file sharing is common. |
| NATS | One subject hierarchy per workspace | Sub-prefix per tentacle | Natural pub/sub within workspace. |
| SPIRE | One trust domain per workspace | Per-tentacle SVID | mTLS identity per-tentacle for security. |

**Why hybrid over per-tentacle everything**: Cross-tentacle data sharing is a real use case (monitor writes data, dashboard reads it). Users think of workspace data as unified, not N silos.

**Why hybrid over fully shared**: Table name collisions, no audit trail for which tentacle accessed what, one bad tentacle can corrupt another's data.

## 5. Permission Model

**Two tiers:**

**Tier 1: Workspace-level (default for Kraken users)**
- Owner: the person who first triggered The Kraken in the channel
- Members: people in the Slack channel get `group-edit` (rwxrwx---) on all tentacles
- Non-members: no access (---rwx---)

**Tier 2: Per-tentacle overrides (for advanced users)**
- Individual tentacles can override via `permissions_set`
- Handles "only I can edit this" use case

**Implementation (Phase 1)**: Store membership in namespace annotations (`tentacular.io/workspace-members: alice@co.com,bob@co.com`). Authz evaluator checks this before falling through to Keycloak group check. No Keycloak admin API needed.

## 6. Workspace Lifecycle

**Creation**: Lazy, triggered by The Kraken on first interaction in a channel.
1. User @mentions Kraken and asks to build something
2. Kraken checks: workspace exists for this channel?
3. If not: calls `ws_create` → creates namespace, provisions exo services, stamps annotations
4. Caches mapping in SQLite

**Joining**: User added to Slack channel → Kraken receives `member_joined_channel` → calls `ws_member_add`

**Leaving**: User leaves channel → `ws_member_remove`

**Deletion**: Explicit, never automatic. Requires owner confirmation. Tears down namespace, exo services, all tentacles.

## 7. Component Changes

### tentacular-mcp (MCP Server)
- New tools: `ws_create`, `ws_get`, `ws_list`, `ws_delete`, `ws_member_add`, `ws_member_remove`
- New annotations: `tentacular.io/workspace`, `tentacular.io/workspace-id`, `tentacular.io/workspace-slack-channel`, `tentacular.io/workspace-members`
- Authz evaluator: new membership check via workspace-members annotation
- Exoskeleton: `WorkspaceIdentity` struct for workspace-level service naming

### thekraken2 (The Kraken)
- `workspaces` SQLite table: `{slack_channel_id, workspace_id, namespace, owner}`
- `workspace_members` table: `{workspace_id, slack_user_id, oidc_email}`
- Auto-create workspace on first channel interaction
- Listen for `member_joined_channel` / `member_left_channel` events
- Pass workspace context to agent (namespace, workspace ID)
- CLAUDE.md: remove namespace instructions, add workspace-aware instructions

### tentacular (CLI)
- `tntc workspace create/list/describe/delete/members/member add/remove`
- `tntc workspace adopt --namespace existing-ns --channel C08XXX`

### tentacular-skill
- Simplify around workspaces
- Remove namespace jargon from agent-facing docs

## 8. Migration Path

**Phase 1: Metadata and UX** (smallest useful increment)
- Workspace annotations on namespaces
- `ws_create/get/list` MCP tools
- The Kraken auto-creates per channel
- Membership via annotations (no Keycloak admin)
- Exoskeleton stays per-tentacle

**Phase 2: Shared exoskeleton services**
- Workspace-level Postgres database, RustFS bucket, NATS account
- Per-tentacle schemas/prefixes within workspace
- Migration tool for existing tentacles

**Phase 3: Keycloak integration**
- Workspace groups in Keycloak
- Slack-to-Keycloak membership sync
- Full RBAC integration

## 9. Open Questions

1. Should workspace creation require a specific Slack channel type? (Public only? Private? DMs?)
2. What happens when the Slack channel is archived? (Freeze? Delete? Leave running?)
3. Should The Kraken support multiple workspaces per channel? (Dev/prod in same channel?)
4. Is "workspace" the right term? Alternatives: "project," "team space," "room."
5. How do platform operators interact? (They use tntc CLI directly, bypass workspace abstraction?)

## 10. Key Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Workspace ID | Derived from Slack channel ID | Deterministic, reversible, no registry needed |
| Exo scoping | Hybrid (shared infra, logical isolation) | Enables cross-tentacle data sharing |
| Membership (v1) | Namespace annotations | No Keycloak admin dependency |
| Permission default | group-edit for members | Collaborative by default |
| Workspace creation | Lazy (on first Kraken interaction) | Zero setup for users |
| Namespace naming | `ws-<channel_id>` | Valid DNS-1123, unique, traceable |
