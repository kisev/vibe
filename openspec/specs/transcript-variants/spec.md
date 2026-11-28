# transcript-variants Specification

## Purpose

A meeting is one event in the app: one row in the list, one date, one place to work. Transcribing its audio again is a new variant of the same meeting, not a new meeting, and the variants are where models are compared and speakers are named.

## Requirements

### Requirement: The left menu lists meetings, not transcriptions

The left menu SHALL show one row per meeting, keyed by the recording or source and its date, and SHALL NOT add a row when the same meeting is transcribed again.

#### Scenario: Re-transcribing a meeting

- **WHEN** the person transcribes a meeting again with another model
- **THEN** the meeting keeps its single row and the new transcript appears as a variant inside it

### Requirement: A meeting's transcripts are variants

The right pane SHALL list the meeting's transcriptions as variants with their model, language and date, SHALL mark the active one, and SHALL open the latest by default. Selecting a variant SHALL drive the transcript view and every export.

#### Scenario: Switching the active variant

- **WHEN** the person selects another variant in the right pane
- **THEN** the transcript view and exports use that variant's text and timings

### Requirement: A meeting can be re-run with another model

The right pane SHALL offer a re-run action with the model, language and options, SHALL append the result as a new variant when it finishes, and SHALL leave the meeting row and the existing variants untouched.

#### Scenario: A second model on the same audio

- **WHEN** the person re-runs a meeting with a different speech-to-text model
- **THEN** a new variant with that model's name is added and the previous variant remains available

### Requirement: Two variants can be compared

The app SHALL compare two variants of one meeting by aligning their segments by time, marking the segments whose text differs, and showing the comparison read-only without changing either record.

#### Scenario: Comparing two transcriptions

- **WHEN** the person compares the original variant and the re-run
- **THEN** the segments align on their timings and the differing text is marked

### Requirement: Speaker work is per variant

Each variant SHALL keep its own speaker names, match memory and excerpts, and the speaker panel SHALL operate on the active variant. Voice profiles SHALL remain shared, so naming a speaker in one variant strengthens the profile the next variant matches.

#### Scenario: Naming a speaker in a variant

- **WHEN** the person names or confirms a speaker in the active variant
- **THEN** that variant's names change, the profile is updated only through the explicit remember action, and other variants keep their own names

### Requirement: Deleting a transcription keeps the meeting

Deleting a variant SHALL remove only that record and the temporary excerpts it referenced. The meeting's folder, its copy of the audio, its device tracks and its video SHALL stay, including when the deleted variant was the last one. A meeting with no variants SHALL remain in the list and open ready to be transcribed again.

#### Scenario: Deleting the only transcription

- **WHEN** a meeting has a single variant and the person deletes it
- **THEN** the meeting row, its audio and its video remain, and the pane offers to transcribe the recording again

### Requirement: Existing duplicate transcripts migrate

On upgrade, transcripts whose source and capture date match SHALL become variants of one meeting, with the newest active, and no transcript record SHALL be deleted.

#### Scenario: An existing set of duplicates

- **WHEN** the app opens with several transcripts of the same source
- **THEN** the list shows one meeting with every transcript present as a variant

### Requirement: A deletion either does what it promised or says why it could not

Every delete action SHALL name exactly what it removes in its confirmation, SHALL report a named error and keep the row when the removal fails, and the app SHALL release its own holds on a meeting's files (the player and any excerpt playback) before removing a meeting's files, so its own playback cannot block the deletion. Deleting the meeting that is currently open SHALL close its view.

#### Scenario: Deleting one variant

- **WHEN** the user picks the row action that the dialog names as deleting one transcript variant
- **THEN** only that variant disappears and the meeting row stays

#### Scenario: Deleting the meeting

- **WHEN** the user picks the row action that the dialog names as deleting the meeting and its media
- **THEN** the row disappears from the list

#### Scenario: The removal fails

- **WHEN** a file inside the meeting folder cannot be removed
- **THEN** a visible error names the failure and the row stays, and the user can retry

#### Scenario: Deleting right after listening

- **WHEN** the user deletes a meeting whose audio or excerpt was playing
- **THEN** playback stops first and the deletion succeeds

#### Scenario: Deleting the open meeting

- **WHEN** the deleted meeting is the one shown in the session
- **THEN** the session returns to the empty state instead of a view whose media is gone
