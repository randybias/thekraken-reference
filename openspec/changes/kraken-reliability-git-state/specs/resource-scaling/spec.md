## ADDED Requirements

### Requirement: Resource limits support 30 concurrent agents
The Helm chart SHALL configure resource limits adequate for MAX_CONCURRENT_AGENTS=30.

#### Scenario: Default resource values
- **WHEN** the Helm chart is rendered with default values
- **THEN** resource requests SHALL be cpu: 500m, memory: 1Gi
- **AND** resource limits SHALL be cpu: 4000m, memory: 8Gi
