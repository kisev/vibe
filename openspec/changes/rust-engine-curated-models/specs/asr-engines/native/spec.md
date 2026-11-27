# Spec Delta

## Purpose

Defines the native Rust inference engine Vibe ships: which GGUF models it loads, how it reports their capabilities, which support models run in-process, and which GGML backends it exposes without a C++ engine build.

## ADDED Requirements

### Requirement: Native engine host

The server SHALL run ASR inference through a native Rust engine linked to the prebuilt GGML libraries, and the build SHALL NOT require a C++ compiler, cmake or a vendored C++ engine.

#### Scenario: Source build

- **WHEN** a clean checkout is built on a supported platform
- **THEN** the build fetches the prebuilt GGML archives and compiles Rust only

#### Scenario: One GGML runtime

- **WHEN** the server binary is inspected
- **THEN** exactly one GGML symbol set is linked, with CPU and the platform GPU backend

### Requirement: Supported ASR models

The engine SHALL load GigaAM v4 RNN-T, GigaAM v4 CTC, GigaAM Multilingual v2 RNN-T, Parakeet Ultra, Nemotron Labs Unified ASR 0.6B and Nemotron 3.5 ASR Streaming 0.6B GGUFs and SHALL reject any other ASR architecture by name instead of decoding it.

#### Scenario: GigaAM v4 loads

- **WHEN** a GigaAM v4 RNN-T GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: GigaAM v4 CTC loads

- **WHEN** a GigaAM v4 CTC GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: Multilingual v2 loads

- **WHEN** a GigaAM Multilingual v2 RNN-T GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: Parakeet Ultra loads

- **WHEN** a Parakeet Ultra GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: Nemotron Unified loads

- **WHEN** a Nemotron Labs Unified ASR 0.6B GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: Nemotron 3.5 loads

- **WHEN** a Nemotron 3.5 ASR Streaming 0.6B GGUF is loaded
- **THEN** the model loads and transcribes

#### Scenario: Unsupported ASR model

- **WHEN** a Whisper, Parakeet TDT v3, other Nemotron ASR, GigaAM v3 or other ASR GGUF is loaded
- **THEN** loading fails with an error naming the unsupported architecture and pointing at the catalog

### Requirement: GGUF is the only ASR container

The engine SHALL accept GGUF ASR models and SHALL reject the legacy whisper `.bin` container with an error naming the format and the catalog.

#### Scenario: Legacy container

- **WHEN** a `.bin` ASR model is loaded
- **THEN** loading fails with a named-format error and no inference starts

### Requirement: Capabilities come from the model

Model metadata SHALL report the loaded model's engine, languages, language detection, VAD requirement, streaming, translation, prompts, timestamps and maximum input duration, and a loaded model's capabilities SHALL equal its metadata.

#### Scenario: Probe and load agree

- **WHEN** metadata is probed and then the same GGUF is loaded
- **THEN** both reports are identical

### Requirement: Support models run in-process

VAD, speaker diarization and speaker identification SHALL run in the same server process on the same GGML runtime; the separate diarization sidecar and its IPC SHALL NOT remain.

#### Scenario: Diarization without a sidecar

- **WHEN** a transcription requests speakers
- **THEN** diarization runs in-process and the packaged server has no `vibe-diarize-native` binary

### Requirement: Backends and fallback

The engine SHALL use the prebuilt Vulkan backend on Windows and Linux and Metal on macOS, SHALL run on CPU when no usable GPU is present, and SHALL keep the existing CPU fallback when a GPU load fails.

#### Scenario: GPU available

- **WHEN** a working GPU backend is present
- **THEN** the device list exposes it and the model can load on it

#### Scenario: No usable GPU

- **WHEN** no Vulkan loader or Metal device is usable
- **THEN** the server runs on CPU without a crash or a new runtime dependency

### Requirement: Speaker ids are one-based along the whole path

Speaker ids emitted by every diarization engine SHALL be one-based by the time they reach the transcript, and a label SHALL NOT shift them again.

#### Scenario: Two speakers in one recording

- **WHEN** the planner reports speakers with ids 0 and 1
- **THEN** the transcript carries "Speaker 1" and "Speaker 2", and no two speakers share a label

### Requirement: An unsupported option carries its own error code

A request rejected for a reason other than the language SHALL NOT be reported as an unsupported language. Each rejection SHALL name the option it concerns.

#### Scenario: A text prompt for a model without prompts

- **WHEN** a request supplies a text prompt to a model that does not support prompts
- **THEN** the response fails with an option-level code and a message naming the prompt, not with `unsupported_language`
