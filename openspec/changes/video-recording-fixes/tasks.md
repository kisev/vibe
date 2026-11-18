# Tasks

- [x] 1. Replace the window-title grab with live desktop capture of the browser window: D3D11 desktop duplication (ddagrab) cropped to the window rectangle on Windows, a desktop-region gdigrab fallback, and the existing platform paths elsewhere; verify frames change over time.
- [x] 2. Mux the meeting's mixed audio into the MP4 on stop (AAC, `-shortest`); keep a silent video with a clear note when no audio take exists.
- [x] 3. Move the finished MP4 into the meeting project folder after the recording is saved and store its path in the meeting record.
- [x] 4. Add the in-app video player: a play action on the meeting, a dialog using the asset protocol with sound and controls, and a clear state when the video or its file is missing.
- [x] 5. Tests: live-frame argument shape per platform, audio mux arguments, the file move, and the player component states.
- [x] 6. Fix the reported defects:
  - The video action starts the audio recording first (configured devices), refuses the video when audio cannot start, stops an audio take it started when video stops, and reflects the recording in the bar.
  - The mux and the move run once the stopped video path, the saved project's audio path and the meeting folder are all known, in either arrival order; `mux_video_audio` verifies the result has an audio stream with ffprobe and reports `videoMuxFailed`.
  - `attachMeetingVideo` receives the saved meeting folder and the video path, with a regression test that the projects root is refused and `videoAttachFailed` surfaced.
  - Video recording settings (codec, CRF/bitrate, resolution, frame rate) persist as `recording.video*` keys, reach `capture_args`, default to libx264/source/30 fps/CRF 28, and hide unavailable hardware encoders.
- [ ] 7. Acceptance is left for the person: record a call with a shared screen, watch the result in the app with sound, confirm the file sits in the meeting folder, and try a hardware encoder on a machine that has one.

## Acceptance notes

- The live-frame guarantee is enforced by construction (desktop capture cropped to the window,
  not a window-title grab) and by the per-platform argument tests. The final proof is a real
  Windows call: `task app:build:windows`, record a shared screen, and confirm the MP4 changes.
- The bundled Windows ffmpeg (gyan.dev essentials, pinned in `scripts/ci/fetch_ffmpeg.py`) must
  list `ddagrab` in `ffmpeg -filters`; when it does not, the recorder probes for it and uses the
  `gdigrab` desktop-region fallback automatically.
