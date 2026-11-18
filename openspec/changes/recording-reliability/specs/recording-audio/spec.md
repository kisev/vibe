# Spec Delta

## Purpose

A recording keeps every selected device's audio: microphones through the input path and render endpoints through WASAPI loopback. A device that cannot deliver audio is named before or during the call instead of leaving an empty track behind.

## ADDED Requirements

### Requirement: System audio is captured through WASAPI loopback

On Windows, a selected render endpoint SHALL be captured through a WASAPI loopback capture client in shared mode at the endpoint's native format, writing the same per-device WAV track and sample counter as a microphone.

#### Scenario: Recording a call through headphones

- **WHEN** the person records with a microphone and the headphone endpoint the meeting app renders to
- **THEN** the headphone track contains the call audio, not an empty WAV header

### Requirement: A silent device is named, not silently kept

The recording preflight SHALL open every selected device, collect a short sample from each microphone and report the microphones that deliver none; the call SHALL start without them and the person SHALL see which device was excluded and why. A render endpoint is not failed by the preflight — an idle endpoint renders nothing — but a loopback track that stays silent during the call SHALL be reported once with a clear message, without stopping the other tracks.

#### Scenario: A busy microphone

- **WHEN** a selected microphone opens but delivers no samples
- **THEN** the start screen names it and the recording proceeds with the devices that work

#### Scenario: A render endpoint with no audio

- **WHEN** a loopback track receives no packets during the call
- **THEN** the person sees one message naming the device and the meeting app's output choice, and the other tracks keep recording

### Requirement: The mix and live loop keep one contract

Microphone and loopback tracks SHALL feed the same meter, sample counter, lost-device probe and mixer, so the mix, per-device tracks and live transcription need no per-backend branching.

#### Scenario: Mixing the call

- **WHEN** the recording stops
- **THEN** the mix contains every track that delivered samples and the per-device files stay playable
