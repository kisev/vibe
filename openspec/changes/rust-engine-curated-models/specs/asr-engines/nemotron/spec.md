# Spec Delta

## Purpose

Defines the two Nemotron ASR models Vibe ships: their languages, language detection, offline and streaming modes, and their input windows.

## ADDED Requirements

### Requirement: Nemotron Labs Unified languages

Nemotron Labs Unified ASR 0.6B SHALL transcribe its 25 European languages, including Russian, and SHALL report automatic language selection.

#### Scenario: Russian

- **WHEN** Nemotron Labs Unified transcribes Russian audio
- **THEN** the transcript is Russian

#### Scenario: Another supported language

- **WHEN** it transcribes another reported language
- **THEN** the transcript is produced in that language

#### Scenario: Unsupported language

- **WHEN** a request asks for a tag the model does not report
- **THEN** the request fails with `unsupported_language` before inference

### Requirement: Nemotron Labs Unified modes

Nemotron Labs Unified SHALL report both offline and streaming inference, and a streaming run SHALL commit text before the input ends with the model's 160 ms-or-higher latency setting.

#### Scenario: Offline batch

- **WHEN** a file is transcribed with Nemotron Labs Unified in batch mode
- **THEN** the batch path produces the transcript

#### Scenario: Low-latency streaming

- **WHEN** the model streams audio at its lowest supported latency
- **THEN** committed text arrives before finalize

### Requirement: Nemotron 3.5 languages

Nemotron 3.5 ASR Streaming 0.6B SHALL transcribe its 32 languages, including Russian, and SHALL report automatic language detection.

#### Scenario: Russian

- **WHEN** Nemotron 3.5 transcribes Russian audio
- **THEN** the transcript is Russian

#### Scenario: CJK, Arabic or another of its languages

- **WHEN** it transcribes one of its non-European languages
- **THEN** the transcript is produced in that language

### Requirement: Nemotron 3.5 streaming

Nemotron 3.5 SHALL report streaming on and SHALL emit committed segments before the input ends, while a batch run over the same audio remains available.

#### Scenario: Streaming

- **WHEN** Nemotron 3.5 receives audio through the streaming endpoint
- **THEN** committed segments arrive before finalize

#### Scenario: Batch

- **WHEN** the same model transcribes a file in batch mode
- **THEN** the batch result is produced

### Requirement: Nemotron input windows

Each Nemotron model SHALL declare its maximum batch input duration in metadata, and a long file SHALL be split at that model's window.

#### Scenario: Long file

- **WHEN** a long file is transcribed with either Nemotron model
- **THEN** every model input is within that model's declared window

#### Scenario: Metadata reports the window

- **WHEN** metadata is requested for either Nemotron model
- **THEN** the response reports its maximum input duration

### Requirement: Only two Nemotron ASR variants are offered

The catalog SHALL offer Nemotron Labs Unified and Nemotron 3.5 ASR Streaming only; other Nemotron ASR variants SHALL NOT appear.

#### Scenario: Catalog

- **WHEN** the models settings list is opened
- **THEN** the two Nemotron ASR entries are present and no other Nemotron ASR variant is offered

#### Scenario: Retired variant

- **WHEN** a different Nemotron ASR GGUF is loaded
- **THEN** loading fails with an error naming the unsupported variant
