# Proposal

## Why

The browser's record-video action produces a file that lasts as long as the meeting but shows a single static frame, has no sound, lands in the projects root instead of the meeting folder, and cannot be watched inside the app. A recording nobody can watch or find is worse than no recording.

## What Changes

- Video capture takes live frames of the browser window from the desktop compositor (D3D11 desktop duplication on Windows, with a desktop-region grab fallback) instead of a window-title grab that yields one frame of GPU-composited content.
- The meeting's mixed audio is muxed into the MP4 when recording stops, so the file carries both picture and sound; a video recorded without an audio take stays silent and says so.
- The finished MP4 moves into the meeting's project folder once the recording is saved, and the meeting record stores its path.
- The meeting view offers a play action that opens the video in an in-app player with sound and controls.

## Capabilities

- `video-capture` (new): how the app records, files and plays the browser window video.

## Impact

The Windows video recorder arguments and stop path, the recording finish plumbing, the transcript/meeting record, the session view and its player.

## Non-Goals

- Editing or trimming the video.
- Recording video without the browser window (screen capture of the whole desktop by request).
- Uploading or transcoding the video beyond muxing the audio.
