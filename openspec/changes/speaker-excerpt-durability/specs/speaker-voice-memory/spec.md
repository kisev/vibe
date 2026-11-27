# Spec Delta

## ADDED Requirements

### Requirement: The speaker determination survives restarts

The speaker determination SHALL stay available on a saved meeting across any number of restarts: while the list is not fully confirmed, opening the meeting shows the panel with playable excerpts and every pending action. Once every speaker is confirmed, the panel SHALL show the list as confirmed, keep names editable, and offer a reset that re-opens the determination.

#### Scenario: Reopened mid-determination

- **WHEN** a meeting whose speaker list is not fully confirmed is reopened after a restart
- **THEN** the panel shows every row with a working play button and its pending accept, reject and rename actions

#### Scenario: Confirmed list

- **WHEN** every speaker of a meeting carries a confirmed or user-typed name
- **THEN** the panel shows the list as confirmed without pending actions, and names remain editable

#### Scenario: Resetting a confirmed list

- **WHEN** the user resets a confirmed speaker list
- **THEN** the determination re-runs and the rows return to their proposal state

### Requirement: The determination can be re-run without re-transcribing

Resetting the determination SHALL re-match each speaker's stored embeddings against the current profiles locally, without re-transcribing the audio and without a server round-trip, so profile renames, merges and deletions take effect on the next run.

#### Scenario: Profiles changed since the transcript

- **WHEN** profiles were renamed, merged or deleted after a transcript was saved and the user resets its determination
- **THEN** the proposals reflect the current profiles

#### Scenario: No audio decoding on re-run

- **WHEN** the determination is re-run
- **THEN** it completes from the stored embeddings alone

### Requirement: A diarized meeting always keeps playable media

When a meeting is saved with diarization or voice memory, the saved record SHALL carry a playable media copy, and the save SHALL NOT silently fall back to a temporary or external path for playback.

#### Scenario: Saved with speakers

- **WHEN** a diarized meeting is saved
- **THEN** its project folder contains the media copy and playback resolves to it

#### Scenario: The copy fails

- **WHEN** the media copy cannot be written for a diarized meeting
- **THEN** the save reports the failure instead of storing a path playback cannot use after a restart

## MODIFIED Requirements

### Requirement: A voice sample can be heard per speaker

The speaker list SHALL offer playback of a short excerpt of each speaker's own audio (about ten to fifteen seconds) so the user can decide identity by ear. Playback SHALL read the speaker's span from the meeting's durable media copy, SHALL stop early on request, and starting one excerpt SHALL stop any other playing excerpt. Playback availability SHALL NOT depend on temporary files surviving a restart.

#### Scenario: Listening to a speaker

- **WHEN** the user presses play on a speaker row
- **THEN** that speaker's excerpt plays from the meeting's media copy, and pressing play on another speaker stops the first

#### Scenario: No usable excerpt

- **WHEN** a speaker has no speech long enough for an excerpt
- **THEN** the row says so and the play action is unavailable for that speaker

#### Scenario: Play after a restart

- **WHEN** a saved meeting is reopened after a restart and a speaker's play button is pressed
- **THEN** the excerpt plays, with no dependency on the temp folder
