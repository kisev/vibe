# Tasks

## 1. System audio through WASAPI loopback

- [x] 1.1 Add the `wasapi` crate for Windows and a loopback capture backend that writes render-endpoint packets to the existing per-device WAV writer, meter and sample counter.
- [x] 1.2 Unify the capture handle (`CaptureStream`: cpal input or wasapi loopback) so the mixer, lost-device probe and live loop stay backend-agnostic.
- [x] 1.3 Extend the preflight `validate_recording_devices` to play each selected microphone briefly and report the ones that deliver no samples; show the reason on the recording screen. A loopback track that never receives a packet is reported once during the call instead of being truncated.
- [x] 1.4 Tests: stream selection (input vs render), packet-to-WAV writing and the silence verdict for a preflight with no samples.

## 2. Queue and activity surface

- [x] 2.1 Make "New transcription" keep running and queued jobs and drop only idle rows; test the pure selection.
- [x] 2.2 Play the completion sound and focus only for a run that ended without an abort; test the predicate.
- [x] 2.3 Remove the duplicate activity strip above the pane; add per-entry cancel to the left menu's "In progress" rows.

## 3. Stable meeting order

- [x] 3.1 Store `createdAt` in `meeting.json` at creation, backfill legacy indexes from the oldest variant, and stop deriving the row date from the newest variant.
- [x] 3.2 Order the list by capture date, then meeting creation time, then folder; test that appending and deleting variants never moves a row.

## 4. Validation

- [ ] 4.1 Desktop unit suite, typecheck, lint and i18n audit are green.
- [ ] 4.2 Windows installer builds with the loopback backend.
- [ ] 4.3 Acceptance is left for the person: record a call with a microphone and the meeting app's output endpoint, see both tracks filled, and cancel work from the left menu while a batch runs.
