# Spec Delta

## Purpose

Defines the Parakeet Ultra behavior Vibe ships: its 25 European languages, language detection, timestamps, batch-only inference and its input window.

## ADDED Requirements

### Requirement: Parakeet Ultra languages

The engine SHALL transcribe Parakeet Ultra for its 25 European languages, including Russian, and SHALL report those languages with automatic language detection on.

#### Scenario: Russian

- **WHEN** Parakeet Ultra transcribes Russian audio
- **THEN** the transcript is Russian

#### Scenario: Another supported language

- **WHEN** Parakeet Ultra transcribes audio in any other reported language
- **THEN** the transcript is produced in that language

#### Scenario: Unsupported language

- **WHEN** a request asks for a tag Parakeet Ultra does not report
- **THEN** the request fails with `unsupported_language` before inference

### Requirement: Parakeet Ultra is batch-only

Parakeet Ultra SHALL report streaming off and SHALL transcribe through the batch path; a streaming request SHALL use the end-of-run batch behavior rather than claiming incremental output.

#### Scenario: Batch transcription

- **WHEN** a file is transcribed with Parakeet Ultra
- **THEN** the batch path produces the transcript

#### Scenario: Streaming request

- **WHEN** Parakeet Ultra receives a streaming request
- **THEN** the response is produced as a single end-of-run batch result

### Requirement: Parakeet Ultra timestamps and window

Parakeet Ultra SHALL report token timestamps and a maximum input duration, and a long file SHALL be split at that declared window.

#### Scenario: Timestamps

- **WHEN** Parakeet Ultra transcribes a clip
- **THEN** the result carries timestamps

#### Scenario: Long file

- **WHEN** a long file is transcribed with Parakeet Ultra
- **THEN** every model input is within the declared window

### Requirement: Only Ultra is offered

The Parakeet family SHALL offer only Parakeet Ultra; Parakeet TDT v3, 1.1B, 110M, Multitalker and the language-specific Parakeet variants SHALL NOT appear in the catalog.

#### Scenario: Parakeet catalog

- **WHEN** the models settings list is opened
- **THEN** the only Parakeet entry is Parakeet Ultra

#### Scenario: Retired Parakeet file

- **WHEN** a Parakeet TDT v3 or another retired Parakeet GGUF is loaded
- **THEN** loading fails with an error naming the unsupported variant
