# Spec Delta

## ADDED Requirements

### Requirement: The embedded page can be recorded as video

The bar SHALL offer a video recording action for the open content window. Capture mechanics, file placement and audio coupling are specified by the `video-capture` capability: capture from the desktop compositor — never a window-title grab — the finished MP4 is filed into the meeting's project folder when the recording is saved, and the video action starts the audio take first and refuses to start when the audio cannot start.

#### Scenario: Starting a video take

- **WHEN** the person starts the video action in the bar and the audio take starts
- **THEN** capture begins and the bar shows the recording state

#### Scenario: Audio cannot start

- **WHEN** the person starts the video action and the audio recording cannot start
- **THEN** the video action refuses to start and reports the audio error

#### Scenario: The window closes while recording

- **WHEN** the content window is closed during video capture
- **THEN** the capture stops and the file is finalized rather than left truncated

#### Scenario: Capture is unavailable

- **WHEN** the platform offers no capture backend for the window
- **THEN** the bar reports the reason and records no empty file

#### Scenario: Nothing leaves the device

- **WHEN** video recording runs
- **THEN** the capture is local and no page or network request is involved
