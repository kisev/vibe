# Proposal

## Why

The browser's record-video action produces a file that lasts as long as the meeting but shows a single static frame, has no sound, lands in the projects root instead of the meeting folder, and cannot be watched inside the app. A recording nobody can watch or find is worse than no recording.

## What Changes

- Video capture takes live frames of the browser window from the desktop compositor (D3D11 desktop duplication on Windows, with a desktop-region grab fallback) instead of a window-title grab that yields one frame of GPU-composited content.
- The meeting's mixed audio is muxed into the MP4 when recording stops, so the file carries both picture and sound; the video action starts the audio take first and refuses to start when the audio cannot start, so no silent video take is written.
- The finished MP4 moves into the meeting's project folder once the recording is saved, and the meeting record stores its path.
- The recording finish path is one coordinator: the stopped video path, the saved recording's audio path and its meeting folder are combined whenever they become known, so the mux and the move always run; the muxed MP4 is verified to carry an audio stream before it replaces the silent file.
- Video capture settings (H.264 encoder, CRF/bitrate quality, resolution, frame rate) persist as config keys and default to libx264 at source size and 30 fps; hardware encoders the machine cannot run are not offered.
- The meeting view offers a play action that opens the video in an in-app player with sound and controls.

## Capabilities

- `video-capture` (new): how the app records, files and plays the browser window video.

## Impact

The Windows video recorder arguments and stop path, the recording finish plumbing, the transcript/meeting record, the session view and its player.

## Non-Goals

- Editing or trimming the video.
- Recording video without the browser window (screen capture of the whole desktop by request).
- Uploading or transcoding the video beyond muxing the audio.
