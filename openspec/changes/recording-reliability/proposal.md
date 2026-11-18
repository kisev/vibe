# Proposal

## Why

Acceptance of the multi-device recording and the parallel transcription queue found four defects: the system-audio device records an empty track while the microphone records, queued work is cancelled by "New transcription" with a fake completion sound, the recents list reorders itself whenever a transcription is added or deleted, and active work is shown twice (the left menu's "In progress" section and a second strip above the pane).

## What Changes

- System audio is captured from a Windows render endpoint through WASAPI loopback instead of the cpal input path, and a device that delivers no samples is named instead of recorded as an empty file. A preflight probe opens every selected device, collects a short sample and reports the ones that produce nothing before the meeting starts.
- "New transcription" clears only idle jobs; running and queued work keeps going. The completion sound plays only when the queue finished its work on its own, never on an abort.
- The recents list is ordered by the meeting's date (capture date, then the meeting's own creation time), stored once in `meeting.json`, and grouped under a `yyyy-MM-dd` heading for each day, so adding or deleting a variant never moves a row.
- The duplicate activity strip above the pane is removed; running and queued work with its cancel controls lives in the left menu's "In progress" section.

## Capabilities

- `recording-audio` (new): how device tracks are captured, validated and reported.
- `transcription-queue` (new): how parallel work is started, cancelled and surfaced.
- `meeting-list` (new): how the left menu orders meetings.

## Impact

The Windows audio capture backend and the recording start/stop path, the transcription queue and session shell, the recents sidebar, and the meeting index.

## Non-Goals

- Per-application audio capture (WASAPI process loopback): the app records the endpoint mix.
- Changing the transcription engine or the variant model.
- A trash for deleted meetings.
