# Record a meeting from several devices

Vibe can capture several input and output devices at once, so a room microphone and the call's
system audio are recorded together instead of forcing a choice between them.

## Pick the devices

1. Open the **Record** source on the home page.
1. Open **Microphone** and check every input that should be captured.
1. Open **Speakers** and check every output whose loopback should be captured. The same gesture
   unchecks a device. On Windows the output is captured through WASAPI loopback, so pick the
   endpoint the meeting app actually plays to; a Bluetooth headset often exposes two endpoints
   (`Headphones` and `Headset`), and only the one carrying the call has audio.
1. Read the panel before pressing **Record**: every selected device has a meter, the total track
   count is shown, and an estimate gives the disk use of an hour of recording.

An empty selection blocks the start. A device that cannot be opened is named before the recording
starts and is left out of that run; the others still record. A microphone that opens but delivers
no samples is named and excluded the same way. An output that exposes no loopback/monitor source
is listed but marked **No loopback** and cannot be selected.

The same devices drive the meeting browser's chrome and the global recording shortcut. A running
recording cannot be retargeted: the pickers lock until it stops.

## What is stored

A recording made from several devices becomes the usual project folder, with:

- `audio.wav` — the mixed track. This is what the project plays and what transcription reads.
- `tracks/01-<device>.wav` — one PCM track per selected device, at the device's native sample rate
  and channel count. They are lossless evidence: listen to a device on its own, or rebuild a
  better mix later.

The mix sums the tracks with a normalization gain so a quiet microphone stays audible, and a
limiter leaves headroom so the sum cannot clip. The first input is the master clock; the other
tracks are resampled in periodic blocks to keep a long meeting aligned.

A device that disappears mid-meeting ends only its own track. The remaining devices keep
recording, Vibe names the lost device in a warning, and the track is marked truncated in the
project record. A selected output that never receives a packet — for example because the meeting
app plays to another endpoint — is named once with the same warning style; its track stays open in
case audio starts later, and the other tracks are unaffected.

## Disk use and cleanup

Every track is roughly the size of one source at its native format, so a three-device recording
costs about three tracks plus the mix. The recording screen's estimate is per hour, using each
device's current format.

After transcription, the mix alone is enough to keep listening and searching. Delete the
`tracks/` folder inside the project to reclaim the per-device copies; the transcript and its
`audio.wav` stay intact. Deleting a project removes its whole folder, tracks included.

## A recording keeps running while you work

Starting a transcription, opening another transcript, or moving between views never stops a
recording. While one runs, a banner names the captured devices, shows the elapsed time, and
offers **Return to recording** and **Stop recording** from every main-window view. Returning
shows the same recording with its elapsed time and the stop control, not a second run.
