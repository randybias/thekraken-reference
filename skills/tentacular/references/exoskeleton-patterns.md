# Exoskeleton Dependency Patterns

Code patterns for using managed dependencies provisioned by the
Tentacular exoskeleton. All dependencies are accessed via
`ctx.dependency("name")` which returns connection details populated
by the MCP server at deploy time.

## ctx.dependency() Return Shape

```typescript
const dep = ctx.dependency("tentacular-rustfs");
// Returns:
// {
//   host: "rustfs-svc.tentacular-exoskeleton.svc.cluster.local",
//   port: "9000",
//   protocol: "http",
//   secret: "access-key-value",
//   secretKey: "secret-key-value",     // for rustfs
//   bucket: "tentacular",              // for rustfs
//   database: "dbname",                // for postgres
//   user: "username",                  // for postgres
// }
```

All values are **strings**. Parse `port` as integer if needed:
`parseInt(dep.port, 10)`.

## RustFS (S3-Compatible Object Store)

Use raw `fetch()` — do NOT import S3 client libraries. RustFS supports
the S3 HTTP API directly.

```typescript
const rustfs = ctx.dependency("tentacular-rustfs");
const scheme = rustfs.protocol === "https" ? "https" : "http";
const baseUrl = `${scheme}://${rustfs.host}:${rustfs.port}`;

// PUT object
const data = new TextEncoder().encode("content here");
await fetch(`${baseUrl}/my-key`, {
  method: "PUT",
  headers: { "Content-Type": "application/octet-stream" },
  body: data,
});

// GET object
const res = await fetch(`${baseUrl}/my-key`);
const content = await res.text();

// DELETE object
await fetch(`${baseUrl}/my-key`, { method: "DELETE" });
```

**Common mistakes:**
- Using `useSSL: true` — rustfs runs on HTTP inside the cluster
- Importing `s3_lite_client` or `@aws-sdk/client-s3` — unnecessary,
  raw fetch works
- Parsing `port` as a number for an S3 client constructor — use it
  as a string in the URL instead

## PostgreSQL

```typescript
import { Client } from "jsr:@db/postgres@0.19.5";

const pg = ctx.dependency("tentacular-postgres");
const client = new Client({
  hostname: pg.host,
  port: parseInt(pg.port, 10),
  database: pg.database,
  user: pg.user,
  password: pg.secret,
  tls: { enabled: false }, // internal cluster — no TLS
});
await client.connect();

// Use client...
await client.queryArray("SELECT 1");

// Always close
await client.end();
```

## Slack API

```typescript
const slack = ctx.dependency("slack-api");
const token = slack.secret; // Bot token from secret

await fetch("https://slack.com/api/chat.postMessage", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${token}`,
  },
  body: JSON.stringify({
    channel: "C0AMY8XNBV2",
    text: "Hello from the workflow!",
  }),
});
```

## Anthropic API (Claude)

```typescript
const anthropic = ctx.dependency("anthropic");
const apiKey = anthropic.secret;

const res = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  },
  body: JSON.stringify({
    model: "claude-sonnet-4-20250514",
    max_tokens: 4096,
    messages: [{ role: "user", content: "Analyze this..." }],
  }),
});
const data = await res.json();
```

## Contract Declaration

Dependencies must be declared in `workflow.yaml` before use:

```yaml
contract:
  version: "1"
  dependencies:
    tentacular-rustfs:
      protocol: http
    tentacular-postgres:
      protocol: postgresql
    anthropic:
      protocol: https
      host: api.anthropic.com
      port: 443
      auth:
        type: bearer-token
        secret: anthropic.api_key
    slack-api:
      protocol: https
      host: slack.com
      port: 443
      auth:
        type: bearer-token
        secret: slack.bot_token
```

For managed dependencies (`tentacular-rustfs`, `tentacular-postgres`),
only set `protocol`. The MCP server fills in host, port, and credentials
at deploy time. Do NOT hardcode host/port/auth for managed deps.
