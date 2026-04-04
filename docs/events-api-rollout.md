# Events API Rollout and Rollback

Procedure for migrating The Kraken from Socket Mode to the HTTP Events API, with verification steps and rollback instructions.

---

## Pre-Deployment Checklist

Before beginning the rollout, confirm every item:

- [ ] Ingress controller (Traefik) is running in the cluster
- [ ] `letsencrypt-prod` ClusterIssuer exists and is ready: `kubectl get clusterissuer letsencrypt-prod`
- [ ] DNS for `kraken.eastus-dev1.ospo-dev.miralabs.dev` resolves to the cluster's Ingress IP
- [ ] Signing Secret is saved to `~/dev-secrets/thekraken-slack.env`
- [ ] Current Socket Mode deployment is healthy (baseline to roll back to)
- [ ] Outbound message tracking code (Phase 1+2) is merged and tested

---

## Rollout

### Stage 1: Deploy Outbound Tracking Only (Socket Mode)

Deploy the Phase 1+2 code changes with Socket Mode still active. This validates the SQLite schema migration and outbound message recording without changing the transport.

```bash
helm upgrade thekraken2 ./charts/thekraken2 \
  --set slack.mode=socket \
  --reuse-values
```

**Verify:**

```bash
# Pod is running
kubectl get pods -l app.kubernetes.io/name=thekraken2

# Send a test message in Slack, then check the database for outbound records
kubectl exec deploy/thekraken2 -- sqlite3 /app/data/messages.db \
  "SELECT id, chat_jid, delivery_status, sent_at FROM outbound_messages ORDER BY id DESC LIMIT 5;"
```

Expected: after the bot replies to a message, a row appears in `outbound_messages` with `delivery_status=sent`.

Do not proceed to Stage 2 until outbound tracking is confirmed working.

---

### Stage 2: Deploy HTTP Mode

Switch the transport to HTTP. This creates the Service and Ingress, and starts Bolt's HTTP server instead of the Socket Mode WebSocket.

```bash
helm upgrade thekraken2 ./charts/thekraken2 \
  --set slack.mode=http \
  --set secrets.slackSigningSecret="<signing-secret>" \
  --reuse-values
```

**Verify infrastructure:**

```bash
# Ingress is created and has an address
kubectl get ingress -l app.kubernetes.io/name=thekraken2

# TLS certificate is issued (may take 30-60 seconds on first deploy)
kubectl get certificate -l app.kubernetes.io/name=thekraken2
# STATUS should be "True"

# Health endpoint responds
curl -s https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz
# Expected: 200 with JSON health status

# TLS is valid (no certificate warnings)
curl -sI https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz | head -5
```

**Verify Bolt HTTP server:**

```bash
# Pod logs should show HTTP server started, no Socket Mode connection
kubectl logs -l app.kubernetes.io/name=thekraken2 --tail=30
```

Do not proceed to Stage 3 until the health endpoint returns 200 with a valid TLS certificate.

---

### Stage 3: Configure Slack Event Subscriptions

This is a manual step in the Slack admin UI. Follow `docs/slack-events-api-setup.md` for detailed instructions.

Summary:
1. Go to https://api.slack.com/apps -> The Kraken -> Event Subscriptions
2. Enable Events
3. Set Request URL to `https://kraken.eastus-dev1.ospo-dev.miralabs.dev/slack/events`
4. Wait for the green Verified checkmark
5. Add all bot events (see setup doc for the full list)
6. Save Changes

**Downtime window:** Between disabling Socket Mode in the code (Stage 2) and completing this step, no Slack events are received. This window is typically under 2 minutes for a dev bot.

---

### Stage 4: End-to-End Verification

Run through each scenario to confirm the migration is complete:

| Test | Expected Result |
|------|----------------|
| `@The Kraken` in #tentacular-agensys | Bot responds in thread |
| Reply in an active thread (no mention) | Bot responds (thread context) |
| Message without mention in a channel | Bot ignores it |
| Kill the pod (`kubectl delete pod -l app.kubernetes.io/name=thekraken2`) | Pod restarts, does NOT double-respond to previously answered messages |
| `curl https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz` | Returns 200 with event recency data |
| Check outbound tracking | `outbound_messages` table has rows for each bot reply |

---

### Stage 5: Cleanup

After confirming everything works:

1. Remove `SLACK_APP_TOKEN` from the deployed secret (not needed in HTTP mode):

```bash
# Update Helm values to omit slackAppToken, or set it empty
helm upgrade thekraken2 ./charts/thekraken2 \
  --set secrets.slackAppToken="" \
  --reuse-values
```

2. Keep Socket Mode enabled in the Slack app config (it is a dev fallback, costs nothing).

---

## Rollback

If the Events API deployment has issues, roll back to Socket Mode.

### Quick Rollback (< 2 minutes)

```bash
helm upgrade thekraken2 ./charts/thekraken2 \
  --set slack.mode=socket \
  --set secrets.slackAppToken="<app-token>" \
  --reuse-values
```

This switches the bot back to Socket Mode. The Ingress and Service remain in the cluster but are unused. No changes are needed in the Slack app config because Socket Mode was kept enabled (Step 3 of the setup doc).

**Verify rollback:**

```bash
# Pod is running with Socket Mode
kubectl logs -l app.kubernetes.io/name=thekraken2 --tail=20
# Should see Socket Mode connection established

# Send a test message in Slack
# Bot should respond normally
```

### Full Rollback (removes HTTP infrastructure)

If you want to fully remove the HTTP mode resources:

```bash
helm upgrade thekraken2 ./charts/thekraken2 \
  --set slack.mode=socket \
  --set ingress.enabled=false \
  --set secrets.slackAppToken="<app-token>" \
  --set secrets.slackSigningSecret="" \
  --reuse-values
```

This removes the Ingress and stops creating the Service. Optionally disable Event Subscriptions in the Slack app config (though leaving them enabled is harmless -- Slack will retry and eventually stop if the URL is unreachable).

---

## Post-Cutover Monitoring

### What to Watch

After switching to HTTP mode, monitor these indicators for the first 24 hours:

**Health endpoint:**

```bash
# Poll health periodically
curl -s https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz | jq .
```

Key fields:
- `slackConnected`: should be `true`
- `lastEventTime`: should update as events arrive (stale > 5 minutes indicates a problem)

**Pod logs:**

```bash
kubectl logs -f -l app.kubernetes.io/name=thekraken2
```

Watch for:
- `ERROR` or `WARN` entries related to Slack event processing
- Signature verification failures (indicates signing secret mismatch or replay attacks)
- HTTP 4xx/5xx responses to Slack's event delivery

**Slack retry behavior:**

Slack retries failed event deliveries 3 times with exponential backoff. If you see `x-slack-retry-num` headers in the logs, it means previous delivery attempts failed. Occasional retries during pod restarts are normal. Persistent retries indicate an application error.

**Outbound tracking:**

```bash
# Check for failed deliveries
kubectl exec deploy/thekraken2 -- sqlite3 /app/data/messages.db \
  "SELECT COUNT(*) FROM outbound_messages WHERE delivery_status='failed' AND sent_at > datetime('now', '-1 hour');"
```

Any non-zero count warrants investigation of the pod logs for `chat.postMessage` errors.
