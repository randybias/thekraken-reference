# Slack Events API Setup

Step-by-step guide for configuring The Kraken's Slack app to use the HTTP Events API instead of (or alongside) Socket Mode.

---

## Prerequisites

Before starting, confirm:

- [ ] The Kraken is deployed with `slack.mode=http` and the Ingress is live
- [ ] TLS certificate is valid: `curl -I https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz` returns 200
- [ ] You have admin access to the Slack app at https://api.slack.com/apps
- [ ] The Signing Secret is saved to `~/dev-secrets/thekraken-slack.env`

---

## Step 1: Open the Slack App Settings

1. Go to https://api.slack.com/apps
2. Select **The Kraken** from your app list
3. You should see the app's **Basic Information** page

<!-- Screenshot: Slack app dashboard showing The Kraken selected, Basic Information page visible -->

---

## Step 2: Copy the Signing Secret

1. On the **Basic Information** page, scroll to **App Credentials**
2. Find **Signing Secret** and click **Show**
3. Copy the value
4. Save it to `~/dev-secrets/thekraken-slack.env` as `SLACK_SIGNING_SECRET=<value>`
5. This secret is passed to the Helm chart via `secrets.slackSigningSecret`

<!-- Screenshot: Basic Information page with App Credentials section expanded, Signing Secret field highlighted -->

The Signing Secret is used to verify that incoming HTTP requests actually originate from Slack. Every Events API request includes an `X-Slack-Signature` header that Bolt validates against this secret. Without it, anyone could POST fake events to your endpoint.

---

## Step 3: Verify Socket Mode Is Enabled (Keep It)

1. In the left sidebar, click **Socket Mode**
2. Confirm the toggle is **ON**
3. Do NOT disable it

<!-- Screenshot: Socket Mode settings page with the toggle in the ON position -->

Socket Mode and the Events API coexist in the Slack app config. The bot's `SLACK_MODE` environment variable controls which transport the code actually uses. Keeping Socket Mode enabled allows you to fall back to `SLACK_MODE=socket` for local development without changing the Slack app configuration.

---

## Step 4: Enable Event Subscriptions

1. In the left sidebar, click **Event Subscriptions**
2. Toggle **Enable Events** to **ON**
3. In the **Request URL** field, enter:

```
https://kraken.eastus-dev1.ospo-dev.miralabs.dev/slack/events
```

4. Slack will immediately send a challenge request to this URL
5. Wait for the green **Verified** checkmark to appear

<!-- Screenshot: Event Subscriptions page with Enable Events toggled ON, Request URL field filled in, showing the green "Verified" checkmark -->

If verification fails:
- Confirm the pod is running: `kubectl get pods -l app.kubernetes.io/name=thekraken2`
- Confirm the Ingress is routing: `curl -v https://kraken.eastus-dev1.ospo-dev.miralabs.dev/slack/events` (expect a 200 or Bolt's default response, not a connection error)
- Confirm TLS is valid: `curl -I https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz` (no certificate errors)
- Check pod logs for the challenge request: `kubectl logs -l app.kubernetes.io/name=thekraken2 --tail=50`

---

## Step 5: Subscribe to Bot Events

1. On the same **Event Subscriptions** page, scroll down to **Subscribe to bot events**
2. Click **Add Bot User Event** and add each of the following:

### Core message events (required now)

| Event | Description |
|-------|-------------|
| `message.channels` | Messages in public channels the bot is in |
| `message.groups` | Messages in private channels the bot is in |
| `message.im` | Direct messages to the bot |
| `message.mpim` | Group DM messages |
| `app_mention` | Explicit `@The Kraken` mentions (fires separately from message events) |

### Channel lifecycle events (for future enclave support)

| Event | Description |
|-------|-------------|
| `member_joined_channel` | User joins a channel -- future enclave membership sync |
| `member_left_channel` | User leaves a channel -- future enclave membership removal |
| `channel_rename` | Channel renamed -- future enclave name sync |
| `channel_archive` | Channel archived -- future enclave freeze |
| `channel_unarchive` | Channel unarchived -- future enclave unfreeze |

<!-- Screenshot: Subscribe to bot events section with all 10 events listed above added -->

3. Click **Save Changes** at the bottom of the page

---

## Step 6: Verify the URL Challenge Succeeded

After saving, confirm:

1. The **Request URL** still shows a green **Verified** checkmark
2. If the checkmark disappeared or turned red, Slack re-challenged and it failed -- check the troubleshooting steps in Step 4

---

## Step 7: Verify Events Are Flowing

1. Go to a channel where The Kraken is a member
2. Send a message mentioning `@The Kraken`
3. The bot should respond within a few seconds
4. Check pod logs to confirm the event was received over HTTP (not Socket Mode):

```bash
kubectl logs -l app.kubernetes.io/name=thekraken2 --tail=20
```

You should see event processing log lines without any Socket Mode connection messages.

---

## Troubleshooting

### Challenge verification fails immediately

The Ingress or TLS is not ready. Verify:

```bash
# Check Ingress exists and has an address
kubectl get ingress -l app.kubernetes.io/name=thekraken2

# Check TLS certificate is issued
kubectl get certificate -l app.kubernetes.io/name=thekraken2

# Test the endpoint directly
curl -v https://kraken.eastus-dev1.ospo-dev.miralabs.dev/healthz
```

### Challenge verified but no events arrive

- Confirm you clicked **Save Changes** after adding bot events
- Confirm the bot is a member of the channel you are testing in
- Check that `SLACK_MODE` is set to `http` in the pod's environment:

```bash
kubectl exec deploy/thekraken2 -- printenv SLACK_MODE
```

### Events arrive but bot does not respond

This is an application-level issue, not a Slack configuration issue. Check pod logs for errors in the message processing pipeline.

### Falling back to Socket Mode

If the HTTP Events API has issues in production:

1. Set `slack.mode=socket` in the Helm values
2. Redeploy -- the bot will use Socket Mode with the existing `SLACK_APP_TOKEN`
3. No changes needed in the Slack app config (Socket Mode stays enabled)

See `docs/events-api-rollout.md` for the full rollback procedure.
