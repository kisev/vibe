# Design

## Context

The recorder owns one input stream and one output loopback stream; the pickers store a single device name each, and the project folder holds one audio file. WASAPI loopback on Windows supplies the output capture; the same selection drives the meeting recorder and the manual record button.

## Decisions

- **Selections become sets.** The stored input and output selections become lists of device names — the stable identity the pickers already match by, never enumeration ids. Existing single selections migrate to a one-element list, so an upgrade never loses a working setup.
- **One capture stream per device.** Each selected device is opened at its native rate and channel count, and written as its own PCM file under `tracks/` in the project folder. A device that fails to open is reported before recording starts and excluded from the set, instead of silently producing a missing voice; the start fails only when no selected device remains, and no device is ever replaced by another the person did not choose.
- **The mix is derived, the tracks are the record.** The mixed file stays the project's audio and the transcription input. It is produced by summing the device streams with a normalization gain so a quiet microphone does not disappear. The per-device tracks are lossless evidence and allow a later re-mix.
- **Clock drift is reconciled, not ignored.** Devices have independent clocks; over a long meeting their sample counts diverge. The first input is the master clock; each other stream is resampled in periodic blocks to the master's timeline. Short recordings see no audible artifact, long ones keep their sync.
- **The active set is visible before and during recording.** The recording screen lists every active device with its own level meter, shows the total track count, and refuses to start when the set is empty in both directions — no input and no output selected. A direction left empty is an explicit no-device choice for that direction, not a blocked start: the other direction still records. This is the fix for the wrong-device mistake: the person sees what will be captured before speaking.
- **A lost device ends only its track.** Disconnection or a driver reset stops that stream, keeps the others running, marks the track as ended early, and shows a warning while the recording continues.
- **Output capture stays loopback.** Selected output devices are captured through their monitor/loopback source; a device that exposes no loopback is marked unavailable in the picker instead of being silently skipped.

## Risks / Trade-offs

- [More disk use] → the recording screen estimates size from the selected devices and duration before starting; tracks can be deleted after transcription.
- [Mixing can clip] → normalization gain plus headroom, and the per-device tracks allow a re-mix.
- [Drift correction resamples every stream] → periodic block resampling only on streams behind the master; the master track is untouched.
- [Some platforms cannot capture several loopbacks] → the picker marks unsupported combinations and the recorder falls back to the devices it can open, with a warning.
- [Transcription quality on a mix with silence gaps] → the mix uses the same normalization as today; the per-device tracks are the fallback for a manual re-mix.
