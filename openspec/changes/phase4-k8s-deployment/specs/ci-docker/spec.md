## ADDED Requirements

### Requirement: GitHub Actions builds and pushes image on tag
A GitHub Actions workflow SHALL build the Docker image and push it to GHCR when a git tag matching `v*` is pushed. The image SHALL be tagged with both the git tag and `latest`.

#### Scenario: Tag push triggers build
- **WHEN** a tag matching `v*` is pushed to the repository
- **THEN** the workflow SHALL build the Docker image and push `ghcr.io/randybias/thekraken2:<tag>` and `ghcr.io/randybias/thekraken2:latest`

#### Scenario: Non-tag push does not trigger
- **WHEN** a commit is pushed to any branch without a tag
- **THEN** the workflow SHALL NOT run
