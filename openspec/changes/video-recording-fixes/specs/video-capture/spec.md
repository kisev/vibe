# Spec Delta

## Purpose

The browser's video recording captures the moving picture and the meeting's sound, is stored with the meeting it belongs to, and can be watched inside the app.

## ADDED Requirements

### Requirement: Video capture records live frames

The recorder SHALL capture the browser window's live content from the desktop compositor rather than a window-title grab, so the file plays as video instead of a single frame lasting the meeting.

#### Scenario: A shared screen during a call

- **WHEN** the person records video while a shared screen changes
- **THEN** the MP4 plays the changes, not one still frame

### Requirement: The video carries the meeting audio

When the audio recording is available, stopping the video SHALL mux the meeting's mixed audio into the MP4, so the file carries both picture and sound. The video action SHALL start the audio take first and SHALL refuse to start when the audio recording cannot start, reporting the audio error, so a video take without its audio does not exist.

#### Scenario: Watching a recorded meeting

- **WHEN** the person plays the video of a recorded meeting
- **THEN** the voices are audible in sync with the picture

#### Scenario: Audio cannot start

- **WHEN** the person starts the video action and the audio recording cannot start
- **THEN** the video action refuses to start and reports the audio error

### Requirement: The video is filed with its meeting

The finished MP4 SHALL be moved into the meeting's project folder when the recording is saved, and the meeting record SHALL store its path.

#### Scenario: Finding the file

- **WHEN** the meeting is saved
- **THEN** the video sits in that meeting's folder, not in the projects root

### Requirement: The video plays in the app

The meeting view SHALL offer a play action that opens the video in an in-app player with sound and controls.

#### Scenario: Playing the meeting video

- **WHEN** the person presses play on a meeting with a video
- **THEN** the video opens in the app and plays with sound

### Requirement: Video capture is configurable

The app SHALL let the person choose the H.264 encoder, the quality (CRF for the software encoder, bitrate for hardware encoders), the resolution and the frame rate, persist the choice as configuration, and apply it to the next capture. Hardware encoders the machine cannot run SHALL NOT be offered. The container SHALL remain MP4.

#### Scenario: A machine with a hardware encoder

- **WHEN** the person opens the video settings on a machine whose ffmpeg can run NVENC
- **THEN** the hardware encoder is offered and the recording uses it
- **AND** on a machine without it, only the encoders that run are offered
