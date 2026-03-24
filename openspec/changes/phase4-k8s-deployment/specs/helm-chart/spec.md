## ADDED Requirements

### Requirement: Helm chart deploys single-container pod
The Helm chart SHALL create a Deployment with a single container running the thekraken2 image. The Deployment SHALL have 1 replica, resource limits, **Recreate** update strategy (SQLite does not support concurrent writers), and liveness/readiness probes pointing at `/healthz`. The pod SHALL pass the `restricted` pod security standard.

#### Scenario: Helm install creates working deployment
- **WHEN** `helm install thekraken2 charts/thekraken2/ --set secrets.slackBotToken=X --set secrets.slackAppToken=X --set secrets.anthropicApiKey=X`
- **THEN** a Deployment, PVC, ConfigMap, Secret, NetworkPolicy, and ServiceAccount SHALL be created

#### Scenario: Pod starts and connects to Slack
- **WHEN** the pod starts with valid Slack tokens
- **THEN** the readiness probe SHALL pass within 60 seconds

### Requirement: Single PVC with subPaths for persistence
The Helm chart SHALL create a single PersistentVolumeClaim with subPath mounts for `data/`, `groups/`, and `store/` directories. The PVC SHALL default to 1Gi ReadWriteOnce. Using a single PVC with subPaths simplifies backup (one target).

#### Scenario: Pod restart preserves data
- **WHEN** the pod is restarted (e.g., rolling update)
- **THEN** the SQLite database SHALL be intact on the PVC and conversation history SHALL be preserved

### Requirement: NetworkPolicy restricts egress
The Helm chart SHALL create a NetworkPolicy that denies all egress by default and allows only: Slack API (*.slack.com:443), Anthropic API (api.anthropic.com:443), tentacular-mcp service (configurable port), and kube-dns (port 53). The NetworkPolicy SHALL also explicitly deny all ingress.

#### Scenario: Egress to Slack allowed
- **WHEN** the pod attempts to connect to wss-primary.slack.com:443
- **THEN** the connection SHALL be allowed by the NetworkPolicy

#### Scenario: Egress to unknown host denied
- **WHEN** the pod attempts to connect to an unlisted host
- **THEN** the connection SHALL be denied by the NetworkPolicy

### Requirement: Secrets managed via Kubernetes Secret
The Helm chart SHALL store SLACK_BOT_TOKEN, SLACK_APP_TOKEN, ANTHROPIC_API_KEY, and TENTACULAR_MCP_TOKEN in a Kubernetes Secret. The Secret SHALL be mounted as environment variables in the pod.

#### Scenario: Secrets injected as env vars
- **WHEN** the pod starts
- **THEN** the four secret env vars SHALL be populated from the Kubernetes Secret
