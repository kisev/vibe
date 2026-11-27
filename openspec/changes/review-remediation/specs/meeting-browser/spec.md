# Spec Delta

## ADDED Requirements

### Requirement: Strict resource filtering holds on every platform

A strict filtering mode SHALL enforce both the navigation and the resource allowlist on every platform it is offered on. A platform that cannot enforce resource filtering SHALL NOT offer the strict mode, and degradation to navigation-only blocking SHALL NOT happen silently — an enforcement gap SHALL be reported.

#### Scenario: Strict mode on a platform without a filter

- **WHEN** the user enables strict filtering on a platform where resource blocking is not implemented
- **THEN** the setting is unavailable there, or the platform's filter is enforced — never a silent no-op

### Requirement: The meeting log does not carry a secret

Log output SHALL NOT contain a full meeting URL. When a URL must be logged, only its scheme and host are written.

#### Scenario: A Zoom meeting is opened

- **WHEN** the meeting browser loads a Zoom address that carries a password or token
- **THEN** the log line names the host, and no part of the meeting secret appears in any log file
