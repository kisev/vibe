# Spec Delta

## Purpose

Parallel transcription work is started, watched and cancelled from one place, and starting a new session never destroys work in flight.

## ADDED Requirements

### Requirement: New transcription keeps work in flight

Starting a new transcription SHALL clear only idle session rows (finished or failed jobs the person is no longer working with) and SHALL NOT cancel or remove running and queued jobs.

#### Scenario: Starting a new session during a batch

- **WHEN** transcriptions are running or queued and the person starts a new transcription
- **THEN** the running and queued jobs keep their progress and remain cancellable

### Requirement: The finish sound belongs to a finished run

The completion sound and focus action SHALL play only when the queue ran out of work by itself. An aborted run (cancel all or a reset) SHALL NOT play the sound.

#### Scenario: Cancelling a batch

- **WHEN** the person cancels while jobs are running or queued, after any earlier file already finished
- **THEN** no completion sound plays

### Requirement: Active work has one surface

Running and queued transcriptions SHALL be listed in the left menu's "In progress" section with their progress and a cancel control for each entry, and SHALL NOT also appear as a second strip above the transcript pane.

#### Scenario: Cancelling one queued job

- **WHEN** the person cancels a queued entry in the left menu
- **THEN** that entry leaves the queue and every other job keeps running
