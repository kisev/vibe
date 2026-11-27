# Proposal

## Why

Re-transcribing a recording creates another row in the left menu. The meeting is one event with one date, but the list now shows several rows for it, and choosing among them by name is guesswork. Comparing two transcriptions of the same audio — a new model, another language, a different chunking — is impossible without opening rows side by side, and the speaker names of one run do not carry over visibly to the next.

## What Changes

- The left menu lists meetings: one row per meeting or source, never duplicated by a transcription.
- The right pane owns the meeting's transcriptions as variants: a selector showing model, language and date, with the latest active by default.
- A re-run action sits in the right pane and produces a new variant with the chosen model and language without touching the meeting row.
- Two variants can be compared: aligned by time, with the differing segments marked, both readable side by side.
- Speaker profiles and names are handled per variant from the same pane, so a run's speakers can be named, confirmed or corrected without leaving the meeting.
- Existing duplicate rows for the same source are migrated into one meeting with its variants.
- A deletion either does what its dialog promised or says why it could not: the row menu separates deleting one transcript variant from deleting the whole meeting with its media, a failed removal (a locked file) surfaces a named error and keeps the row, the app releases its own playback holds before deleting, and deleting the open meeting closes its view.

## Capabilities

- `transcript-variants` (new): the meeting as the list entity, and transcription variants with comparison and per-variant speaker work.

## Impact

The project and transcript data model, the left menu, the session view, the transcription queue, exports, the transcript store, and migration of existing files.

## Non-Goals

- Merging the text of two variants into one transcript.
- Automatically re-running a meeting when a model changes.
- Sharing variants between devices.
- Changing the transcript file format beyond an additive variant index.
