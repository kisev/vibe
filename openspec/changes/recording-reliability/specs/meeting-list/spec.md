# Spec Delta

## Purpose

The left menu is a stable, date-ordered list of meetings: a meeting keeps its place when its transcriptions are added, switched or deleted.

## ADDED Requirements

### Requirement: Meetings keep their own date

Each meeting SHALL store its creation time once, in `meeting.json`, and the list SHALL date and order the meeting by that time; transcribing again or deleting a variant SHALL NOT change it. A legacy index without the field SHALL be backfilled from its oldest variant.

#### Scenario: Re-transcribing a meeting

- **WHEN** the person adds a new variant to a meeting
- **THEN** the meeting keeps its row, its date and its position in the list

### Requirement: The list is ordered by date

The recents list SHALL be ordered by capture date (newest day first) and, within a day, by the meeting's creation time (newest first), with the folder name as a deterministic tiebreak.

#### Scenario: Several meetings on one day

- **WHEN** the person records several meetings on the same day
- **THEN** the rows appear newest first by their creation time and never reshuffle on unrelated writes
