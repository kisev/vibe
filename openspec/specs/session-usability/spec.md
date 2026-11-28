# session-usability Specification

## Purpose

Running work, recorded tracks and transcription versions stay visible and controllable from anywhere in the main window; the app never makes a running job look idle because the person looked at something else.

## Requirements

### Requirement: Running work is visible from every view

The main window's meetings sidebar SHALL carry an in-progress section listing every running and queued transcription with its meeting name, model, language, progress and a cancel action; opening a row SHALL show the job's meeting. The section stays beside the meetings list across the idle, session and recording views and SHALL hide itself when nothing is active.

#### Scenario: A job is running elsewhere

- **WHEN** a transcription runs while the person opens another meeting
- **THEN** the in-progress section still lists it with live progress and the run's own model and language, stamped from the run's snapshot rather than the live selection, and the person can open or cancel it

#### Scenario: A queued job with its own choice

- **WHEN** a transcription is queued with a per-run model and language
- **THEN** its row shows that per-run choice, not the live selection

### Requirement: Progress survives navigation and re-runs

A meeting's running or queued transcription SHALL keep its progress, model and state when the person selects another meeting and returns; a re-run SHALL show the same running state on the meeting row and the versions bar instead of looking idle.

#### Scenario: Leaving and coming back

- **WHEN** the person starts a transcription, opens another meeting, and returns
- **THEN** the progress bar and percentage are where they were and the transcribe action reflects the running job

### Requirement: Recorded tracks can be played in the app

The transcript player SHALL offer a source selector with the mix and each recorded device track, labelled by role where known, and SHALL switch playback to the chosen track without leaving the app; transcript timestamps stay tied to the mix.

#### Scenario: Hearing one side of a meeting

- **WHEN** the person selects the system-audio track in the player
- **THEN** that track plays and the selected source stays visible

### Requirement: Transcription versions are named and dated clearly

The versions selector SHALL be labelled as versions (ru: «Версии»), SHALL show the transcription date with a "transcribed" qualifier so it cannot be mistaken for the meeting date, and SHALL mark the active version.

#### Scenario: Reading the versions bar

- **WHEN** a meeting has several transcriptions
- **THEN** the bar names them as versions and each date reads as the transcription date

### Requirement: A refused host can be allowed

When an address is refused by the browser allowlist, the window SHALL show the blocked notice with an allow action that persists the host and reloads the page.

#### Scenario: Typing a blocked address

- **WHEN** the person types a host the allowlist refuses
- **THEN** the notice offers to allow that host

### Requirement: Video capture accepts any window size

Video capture SHALL round odd window dimensions to even before encoding, so a window of any size records instead of failing in the encoder.

#### Scenario: An odd-sized window

- **WHEN** the captured window is 1622×1175
- **THEN** the MP4 is written with even dimensions instead of the encoder rejecting the frame
