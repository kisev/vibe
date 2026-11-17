# Spec Delta

## ADDED Requirements

### Requirement: Several inputs and outputs record at once

The recorder SHALL accept more than one input device and more than one output (loopback) device and SHALL capture all selected devices simultaneously, each at its native format. A device that cannot be opened SHALL be reported before recording starts and excluded from the set.

#### Scenario: Room microphone plus system loopback

- **WHEN** the person selects a microphone and the loopback of the call output
- **THEN** both are captured at once, with the room voice and the remote voice each present in the recording

#### Scenario: A device cannot be opened

- **WHEN** one selected device fails to open
- **THEN** the recording screen names it before the start, excludes it, and records the remaining devices

### Requirement: A recording keeps a mix and per-device tracks

Each recording SHALL write one mixed track that is the project's audio and transcription input, and one track per selected device under the project folder, so a device can be reviewed and the mix rebuilt later.

#### Scenario: Opening a multi-device recording

- **WHEN** the person opens the project of a recording made from several devices
- **THEN** the mix plays as the project audio and one track per device exists in the project folder

### Requirement: The active device set is visible

Before and during recording the app SHALL list every active device with its own level, SHALL show the total number of tracks, SHALL estimate disk use, and SHALL refuse to start with an empty selection.

#### Scenario: The wrong device is noticed before speaking

- **WHEN** the person opens the recording screen
- **THEN** every active device and its level is visible, so a wrong choice is replaced before the recording starts

#### Scenario: No devices selected

- **WHEN** the selection is empty
- **THEN** the record action is blocked with the reason

### Requirement: A lost device does not end the recording

If a device disappears while recording, its track SHALL end, the other devices SHALL keep recording, and a warning SHALL name the device that stopped.

#### Scenario: A microphone is unplugged mid-meeting

- **WHEN** one input device disconnects
- **THEN** its track stops with a warning and the remaining devices complete the recording

### Requirement: A running recording stays reachable

While a recording runs the app SHALL keep it reachable from every main-window view: transcribing an existing recording, opening a transcript or changing the panel SHALL NOT end the recording, and the person SHALL be able to return to the recording status with its elapsed time and stop control.

#### Scenario: Transcribing an existing recording while recording

- **WHEN** the person starts a transcription of an existing file while a new recording is running
- **THEN** the transcription runs and the recording continues, with its status still reachable

#### Scenario: Returning to the recording

- **WHEN** the person leaves the recording status view and comes back
- **THEN** the view shows the same running recording with its elapsed time and a working stop control
