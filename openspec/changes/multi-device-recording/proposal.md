# Proposal

## Why

Recording picks exactly one input and one output device. In practice a meeting is captured by a room microphone plus the system loopback of the call, and a person who chooses the wrong device gets a recording with only their own voice — or with none of it. The mistake is invisible until the file is played back, and re-recording a meeting is impossible.

## What Changes

- The recorder accepts several input devices and several output (loopback) devices at once and records all of them simultaneously.
- Each recording keeps a mixed track for transcription and one track per device for review, in the project folder.
- The pickers become multi-select, and the recording screen shows which devices are active, with a level per device, before and during the recording.
- The start gate follows the set: a selected device that cannot be opened is reported by name and excluded — never silently replaced by another device — and the start fails only when no selected device remains. An empty selection means no input device and no output device selected; a direction left empty is an explicit no-device choice for that direction, and the other direction still records.
- A device that disappears mid-recording ends its own track and leaves the others running, with a visible warning.
- A running recording stays reachable while the person transcribes an existing recording or moves around the app; its status is never lost and returning to it restores the elapsed time and the stop control.
- The mixed track feeds transcription exactly as today; the per-device tracks are kept for the person and for later re-processing.

## Capabilities

- `audio-device-management` (modified): multi-device selection, simultaneous capture, per-device tracks, the visible active set, and the report-and-exclude start gate that replaces the single-device refusal.

## Impact

The audio device pickers and their stored selections, the recording pipeline and its file layout, the recording screen, the project folder contents, and the docs about recording.

## Non-Goals

- Per-track transcription in this change: the mix is what gets transcribed.
- Echo cancellation or beamforming across devices.
- Network or remote devices.
- Automatic device selection based on the meeting provider.
