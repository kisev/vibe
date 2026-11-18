# Design

## Context

Acceptance evidence on Windows (log 2026-11-18, meeting `CICD Team синк`): three devices selected; the Realtek microphone array wrote a full track, while the Logitech BRIO microphone and the soundcore headphones wrote 68-byte WAV headers. cpal 0.18.2 opened the render endpoint as a loopback input and reported `Xrun` immediately, then delivered no packets for the rest of the call. The three defects in the queue and the list are independent of the audio path.

References: cpal WASAPI loopback (`cpal 0.18.2`, `host/wasapi/device.rs`), Microsoft "Loopback Recording", and the `wasapi` crate's shared-mode capture client.

## Decisions

- **Render endpoints go through the `wasapi` crate, not cpal.** cpal's loopback path delivered no packets on this machine even while the endpoint rendered the call. The crate exposes the same shared-mode, event-driven `IAudioCaptureClient` with the loopback flag and a concrete packet loop, so the failure is visible (initialize, start, packet count) instead of a silent empty track.
- **One capture abstraction, two backends.** `LiveTrack` holds a `CaptureStream` enum: a cpal input stream for microphones, a wasapi loopback stream for render endpoints. Both write the device's native format into the existing `WavWriterHandle` and feed the same meter and the same sample counter, so the mixer, the lost-device probe and the live loop are unchanged.
- **A device that delivers nothing is reported, not recorded.** The preflight probe (`validate_recording_devices`) collects a short sample from every selected microphone and names the ones that stay silent, so a busy camera microphone is excluded before the call. A render endpoint cannot be judged that way — an idle endpoint renders nothing — so a loopback track that never receives a packet is reported once during the call with a pointer to the meeting app's output device; the other tracks keep recording and the track is not truncated on silence alone.
- **The left menu is the only activity surface.** The activity strip above the pane is removed and its cancel control moves into the "In progress" rows. Starting a new transcription keeps running and queued jobs, dropping only idle session rows, so an explicit new session can never cancel work the person did not cancel.
- **The completion sound belongs to a finished run.** It is gated on a run that ended without an abort; an aborted run (cancel all, or a reset) is silent.
- **A meeting has its own creation time.** `meeting.json` stores `createdAt` once, next to `captureDate`; legacy indexes are backfilled from the oldest variant on first read and written back. The list sorts by capture date, then that time, so variant writes and deletions never reorder rows.

## Risks / Trade-offs

- [wasapi loopback still yields silence for a misrouted endpoint] → the preflight probe fails the device before the call and the live warning names it; the person picks the endpoint the meeting app actually uses.
- [A Bluetooth endpoint splits headphones and headset] → both are listed as separate devices; the probe tells which one delivers audio.
- \[Backfilling `createdAt` writes on read\] → best effort and idempotent; a failed write only re-derives the same time on the next read.
- [Removing the strip loses a view-level cancel] → the sidebar rows carry the same cancel and are always visible.
