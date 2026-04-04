## ADDED Requirements

### Requirement: Git is available in the container
The Docker image SHALL include git in the system PATH.

#### Scenario: Agent runs git command
- **WHEN** the agent executes `Bash(git --version)`
- **THEN** git SHALL be available and return a version string

### Requirement: Git state repo is cloned on first boot
The system SHALL clone the git state repo on first boot when `GIT_STATE_ENABLED=true`.

#### Scenario: First boot with git-state enabled
- **WHEN** the pod starts with `GIT_STATE_ENABLED=true` and no existing repo at `/app/data/git-state/`
- **THEN** the entrypoint SHALL clone `GIT_STATE_REPO_URL` to `/app/data/git-state/`
- **AND** git SHALL be configured with identity "The Kraken" and email "kraken@tentacular.dev"

#### Scenario: Restart with existing repo
- **WHEN** the pod restarts with `GIT_STATE_ENABLED=true` and a repo exists at `/app/data/git-state/.git`
- **THEN** the entrypoint SHALL `git pull --ff-only` to sync

#### Scenario: Pull failure is non-fatal
- **WHEN** `git pull` fails (e.g., network issue)
- **THEN** the pod SHALL start anyway with the existing local state

### Requirement: Git credentials are mounted from K8s Secret
The system SHALL mount git credentials from a K8s Secret when `gitState.enabled` is true in Helm values.

#### Scenario: HTTPS PAT credential
- **WHEN** `gitState.credentialsSecret` names a K8s Secret with key `token`
- **THEN** the entrypoint SHALL configure git credential.helper store with the PAT

### Requirement: tntc config includes git_state when enabled
The entrypoint SHALL append `git_state` configuration to `~/.tentacular/config.yaml` when `GIT_STATE_ENABLED=true`.

#### Scenario: Git state config written
- **WHEN** the entrypoint runs with `GIT_STATE_ENABLED=true`
- **THEN** `~/.tentacular/config.yaml` SHALL contain `git_state.repo_path: /app/data/git-state` and `git_state.enabled: true`

### Requirement: Network policy allows git egress
The Helm chart SHALL add an egress rule for SSH (port 22) when `gitState.enabled` is true.

#### Scenario: SSH egress allowed
- **WHEN** `gitState.enabled` is true
- **THEN** the NetworkPolicy SHALL allow egress on TCP port 22
