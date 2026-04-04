## ADDED Requirements

### Requirement: Sender allowlist persists across redeployments
The system SHALL store the sender allowlist at a PVC-backed path (`/app/data/.config/thekraken/sender-allowlist.json`) instead of the container filesystem.

#### Scenario: Fresh deployment
- **WHEN** the pod starts for the first time with no existing allowlist on PVC
- **THEN** the allowlist path SHALL resolve to `/app/data/.config/thekraken/sender-allowlist.json`

#### Scenario: Migration from old path
- **WHEN** the entrypoint detects an allowlist at the old path (`~/.config/thekraken/sender-allowlist.json`) and no file exists at the new PVC path
- **THEN** the entrypoint SHALL copy the old file to the new PVC path

### Requirement: IPC error files are cleaned up
The system SHALL delete IPC error files older than 7 days to prevent unbounded disk usage.

#### Scenario: Old error files exist
- **WHEN** the IPC watcher runs its periodic cleanup cycle
- **AND** error files in `/app/data/ipc/errors/` are older than 7 days
- **THEN** those files SHALL be deleted

#### Scenario: Recent error files preserved
- **WHEN** error files are younger than 7 days
- **THEN** they SHALL NOT be deleted

### Requirement: Conversation archives are retained with a cap
The system SHALL retain a maximum of 100 conversation archive files per group directory.

#### Scenario: Archive exceeds cap
- **WHEN** a new transcript is archived and the `conversations/` directory contains more than 100 files
- **THEN** the oldest files by modification time SHALL be deleted until 100 remain
