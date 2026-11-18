# Tasks

## 1. System audio through WASAPI loopback

- [x] 1.1 Add the `wasapi` crate for Windows and a loopback capture backend that writes render-endpoint packets to the existing per-device WAV writer, meter and sample counter.
- [x] 1.2 Unify the capture handle (`CaptureStream`: cpal input or wasapi loopback) so the mixer, lost-device probe and live loop stay backend-agnostic.
- [x] 1.3 Extend the preflight `validate_recording_devices` to play each selected microphone briefly and report the ones that deliver no samples; show the reason on the recording screen. A loopback track that never receives a packet is reported once during the call instead of being truncated.
- [x] 1.4 Tests: stream selection (input vs render), packet-to-WAV writing and the silence verdict for a preflight with no samples.
- [x] 1.5 Windows host probe: capture the default output while a tone plays and the default microphone at the same time, and require frames on both. — 2026-11-18: `loopback_probe` on the Windows host captured 115,680 loopback frames (peak 0.0630) from "Speakers (Realtek(R) Audio)" and 305,280 microphone bytes simultaneously; `cargo test --release -p vibe` passed 138 tests there, including the seven loopback tests. The soundcore/Headphones endpoints were not enumerated while disconnected.

## 2. Queue and activity surface

- [x] 2.1 Make "New transcription" keep running and queued jobs and drop only idle rows; test the pure selection.
- [x] 2.2 Play the completion sound and focus only for a run that ended without an abort; test the predicate.
- [x] 2.3 Remove the duplicate activity strip above the pane; add per-entry cancel to the left menu's "In progress" rows.

## 3. Stable meeting order

- [x] 3.1 Store `createdAt` in `meeting.json` at creation, backfill legacy indexes from the oldest variant, and stop deriving the row date from the newest variant.
- [x] 3.2 Order the list by capture date, then meeting creation time, then folder; test that appending and deleting variants never moves a row.
- [x] 3.3 Group the recents list under a `yyyy-MM-dd` day heading and cover the grouping and its local-day key with unit tests.

## 4. Validation

- [x] 4.1 Desktop unit suite, typecheck, lint and i18n audit are green.
- [x] 4.2 Windows installer builds with the loopback backend.
- [ ] 4.3 Acceptance is left for the person: a real meeting with the assistant on, hints appearing during the call; the microphone and system-audio capture itself is covered by the host probe.
