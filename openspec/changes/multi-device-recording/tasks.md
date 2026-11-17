# Tasks

## 1. Selection model

- [x] 1.1 Store input and output selections as lists of device ids and migrate existing single selections to one-element lists; verify an upgraded install keeps its working devices.
- [x] 1.2 Make the device pickers multi-select, mark devices whose loopback is unavailable, and keep pinned/hidden device rules working for every entry.
- [x] 1.3 Validate the set before recording: open each device, report the ones that fail, exclude them, and block an empty selection.

## 2. Capture and files

- [x] 2.1 Capture every selected device at its native format and write one PCM track per device under `tracks/` in the project folder, while producing the mixed track that stays the project audio.
- [x] 2.2 Mix with normalization gain and headroom; verify a quiet microphone is audible in the mix and the per-device tracks stay unclipped.
- [x] 2.3 Reconcile clock drift: the first input is master, other streams are resampled in periodic blocks; verify a long recording keeps the tracks aligned.
- [x] 2.4 Handle a device lost mid-recording: end its track, keep the others, mark the track as truncated, and warn by name.

## 3. Recording screen

- [x] 3.1 Show every active device with a level meter, the total track count, and an estimate of disk use before starting.
- [x] 3.2 Keep the set visible while recording and stop cleanly at the end, finalizing every track.
- [x] 3.3 Component tests: multi-select persistence, empty selection blocked, failed device excluded, lost device warning.

## 4. Validation and docs

- [ ] 4.1 End-to-end: record a meeting with one microphone and one loopback, confirm both voices are in the mix and one track per device exists.
- [ ] 4.2 Transcribe the mix and confirm speaker diarization sees both sides.
- [x] 4.3 Docs: which devices can be combined, what the tracks are for, disk use, and how to delete tracks after transcription.
- [ ] 4.4 Acceptance on a real call: the recording contains the local and the remote voice, and the person can hear each device separately.

## 5. A recording stays reachable

- [x] 5.1 Reproduce the failure: start a recording, transcribe an existing transcript, and confirm the UI breaks and the recording status cannot be reopened.
- [x] 5.2 Keep the recorder mounted while the main pane shows a transcript or a queue: the recording state SHALL live above the view switch and not be torn down by navigating.
- [x] 5.3 Add a persistent recording entry point in the main window (banner or button) that returns to the recording status with elapsed time and stop, from any view.
- [ ] 5.4 Verify: transcribe a file during a recording, switch between views, return to the recording, stop it, and confirm the audio file and transcript are intact.
