# Proposal

## Why

Live acceptance exposed UI problems that made finished work look broken: navigating between meetings hid a running transcription and its progress, there was no place to see the queue, recorded device tracks were only reachable in the file manager, re-transcription hid the meetings sidebar, the variants label and dates were ambiguous, the model sections looked foreign in their dark rectangles, video capture failed on odd window sizes, and a refused browser host offered no way to allow it.

## What Changes

- A persistent activity surface lists running and queued transcriptions with meeting, model, language, progress, cancel and open action, visible from every main-window view.
- A meeting's progress survives navigation: selecting another meeting and returning keeps the running job's progress, and a re-run shows the same state instead of looking idle.
- The transcript player offers the mix and each recorded device track, with role labels, and switches sources without leaving the app.
- The variants bar is labelled "Versions" (ru: «Версии»), its dates read as transcription dates, and the active version is marked.
- Re-transcription keeps the meetings sidebar and adds the result as a version instead of opening a second sidebar.
- Model sections use the app's rounded, unboxed style, with the long speech-to-text catalog last.
- Video capture rounds odd window dimensions to even before libx264; a refused browser host shows an allow action when an address is typed.
- Meeting detection stays as-is, its live check is left open for the person to perform later.

## Capabilities

- `session-usability` (new): how running work, versions and recorded tracks stay visible and controllable across the app.

## Impact

The main-window session, queue, sidebar, variants bar, transcript player, meetings sidebar, models settings, video recorder arguments and the browser window.

## Non-Goals

- Per-track transcription: the mix remains the transcription input.
- Changing the meeting-detection signal in this change.
- Merging the AI connection settings; that is a separate, discussed change.
