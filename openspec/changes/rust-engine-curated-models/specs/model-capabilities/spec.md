# Spec Delta

## MODIFIED Requirements

### Requirement: Metadata reports engine capabilities

The model metadata endpoint SHALL report, for any supported model file, the engine name, supported languages, whether language detection is available, whether VAD is required, whether streaming and translation are available, whether prompts are accepted, and whether timestamps are produced.

#### Scenario: GigaAM metadata

- **WHEN** metadata is requested for a GigaAM v4 GGUF
- **THEN** the response reports engine `gigaam`, languages `["ru", "en"]`, language detection off, VAD required, streaming on, translation off, prompts off, and timestamps on

#### Scenario: GigaAM v4 CTC metadata

- **WHEN** metadata is requested for a GigaAM v4 CTC GGUF
- **THEN** the response reports the same languages and capabilities as the RNN-T variant

#### Scenario: Multilingual v2 metadata

- **WHEN** metadata is requested for a GigaAM Multilingual v2 GGUF
- **THEN** the response reports engine `gigaam`, its 21 languages, language detection on, VAD required, streaming on, translation off, prompts off, and timestamps on

#### Scenario: Parakeet Ultra metadata

- **WHEN** metadata is requested for a Parakeet Ultra GGUF
- **THEN** the response reports engine `parakeet`, its 25 languages, language detection on, VAD required, streaming off, translation off, prompts off, and timestamps on

#### Scenario: Nemotron Unified metadata

- **WHEN** metadata is requested for Nemotron Labs Unified ASR 0.6B
- **THEN** the response reports engine `nemotron`, its 25 languages, language detection on, VAD required, streaming on, translation off, prompts off, and timestamps on

#### Scenario: Nemotron 3.5 metadata

- **WHEN** metadata is requested for Nemotron 3.5 ASR Streaming 0.6B
- **THEN** the response reports engine `nemotron`, its 32 languages, language detection on, VAD required, streaming on, translation off, prompts off, and timestamps on

#### Scenario: Unsupported model

- **WHEN** metadata is requested for a GGUF whose architecture is not supported
- **THEN** the response is a `400` error with code `unsupported_model` and names the unsupported architecture

### Requirement: Clients gate unsupported options

Clients SHALL NOT send or present options that the reported capabilities mark unsupported.

#### Scenario: Language selection

- **WHEN** a GigaAM v4 RNN-T model is selected, then v4 CTC, then a Multilingual v2 model, then Parakeet Ultra, then either Nemotron model
- **THEN** the UI offers Russian and English without automatic detection for both v4 variants, the full language list with automatic selection for Multilingual v2, the 25 Parakeet languages with detection for Ultra, and the 25 or 32 Nemotron languages with detection

#### Scenario: VAD requirement

- **WHEN** a model that requires VAD is selected and no VAD model is installed
- **THEN** the UI offers to download the selected VAD model before transcription

#### Scenario: Whisper-only controls

- **WHEN** a non-whisper model is selected
- **THEN** whisper-only controls such as stable timestamps and word timestamps do not appear enabled or effectual

#### Scenario: Translation and prompts

- **WHEN** a model reports translation or prompt support as off
- **THEN** those options are neither sent with a request nor shown as active

## ADDED Requirements

### Requirement: Retired ASR selections migrate to a curated successor

The app SHALL, at startup, revalidate the persisted ASR selection: when the
file is present but the engine rejects its architecture as retired, the app
SHALL offer the curated successor exactly once — GigaAM v3 to GigaAM v4
RNN-T, every other retired family to the locale default — switch the
selection on success while leaving the superseded file on disk, and disable
the selection with a visible notice when the offer is declined or fails. The
migration SHALL be idempotent.

#### Scenario: A retired GigaAM v3 selection

- **WHEN** the app starts with GigaAM v3 selected and the native engine rejects the file by name
- **THEN** the app offers the GigaAM v4 RNN-T download exactly once and switches the selection on success

#### Scenario: A retired Whisper selection

- **WHEN** the app starts with a Whisper model selected and the engine rejects the file by name
- **THEN** the app offers the locale-default curated model exactly once

#### Scenario: The offer is declined

- **WHEN** the successor download is declined or fails
- **THEN** the selection is disabled with a visible notice naming the reason

#### Scenario: Nothing to migrate

- **WHEN** the app starts with a curated model selected or no selection at all
- **THEN** no dialog appears and no files change
