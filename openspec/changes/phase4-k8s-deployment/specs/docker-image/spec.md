## ADDED Requirements

### Requirement: Multi-stage Dockerfile builds minimal production image
The Dockerfile SHALL use a two-stage build. Stage 1 (builder) SHALL run `npm ci` and `npm run build`. Stage 2 (runtime) SHALL copy `dist/`, `node_modules/` (production only), and `package.json` to a `node:22-slim` base image. The Dockerfile SHALL include a HEALTHCHECK directive and SHALL NOT depend on docker.io.

#### Scenario: Image builds successfully
- **WHEN** `docker build .` is run from the project root
- **THEN** the build SHALL complete with exit code 0 and produce an image under 200MB

#### Scenario: Image runs as non-root
- **WHEN** the image is started
- **THEN** the process SHALL run as the `node` user (UID 1000), not root

#### Scenario: Image starts the application
- **WHEN** the container starts with required env vars set
- **THEN** the entrypoint SHALL run `node dist/index.js`

### Requirement: Health endpoint for Kubernetes probes
The application SHALL expose an HTTP endpoint at `GET /healthz` on port 3000. The endpoint SHALL return 200 when Slack is connected and 503 when disconnected.

#### Scenario: Slack connected
- **WHEN** `GET /healthz` is called and the Slack channel reports connected
- **THEN** the response SHALL be 200 with body `{"status":"ok"}`

#### Scenario: Slack disconnected
- **WHEN** `GET /healthz` is called and the Slack channel is not connected
- **THEN** the response SHALL be 503 with body `{"status":"disconnected"}`
