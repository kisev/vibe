# Spec Delta

## ADDED Requirements

### Requirement: Every member declares its lints table

In a workspace that defines lints, every member SHALL declare a `[lints]` table inheriting them, the workspace SHALL deny `missing_lints_inheritance`, and a test SHALL fail on a member without the table: cargo only warns there, no other gate reads the warning, and a member without the table inherits the deny level not at all.

#### Scenario: A member forgets its lints table

- **WHEN** a crate joins a workspace that defines lints without declaring a `[lints]` table
- **THEN** `task scripts:test` fails naming the crate and the two-line fix, instead of cargo printing a warning into a green build

#### Scenario: A build of a dormant member

- **WHEN** a crate that is not in the clippy selection is built on its own
- **THEN** cargo prints no `missing_lints_inheritance` warning for any member of the workspace
