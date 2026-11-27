# Spec Delta

## Purpose

Defines the GigaAM models the app ships: their languages, RNN-T and CTC paths, formatted dual-head output, streaming behavior and per-model input windows.

## ADDED Requirements

### Requirement: GigaAM v4 languages

The engine SHALL transcribe GigaAM v4 RNN-T and GigaAM v4 CTC for Russian and English only, and SHALL report those two languages with automatic language selection off.

#### Scenario: Russian

- **WHEN** a GigaAM v4 model transcribes Russian audio
- **THEN** the transcript is Russian with casing and punctuation

#### Scenario: English

- **WHEN** a GigaAM v4 model transcribes English audio
- **THEN** the transcript is English with casing and punctuation

#### Scenario: Unsupported language

- **WHEN** a request asks a GigaAM v4 model for a language other than Russian or English
- **THEN** the request fails with `unsupported_language` before inference

### Requirement: GigaAM v4 CTC fast tier

GigaAM v4 CTC SHALL transcribe Russian and English with its CTC head, report streaming on, and be selectable alongside RNN-T as the lower-latency variant.

#### Scenario: CTC transcription

- **WHEN** a GigaAM v4 CTC model transcribes Russian or English audio
- **THEN** the CTC head produces the transcript

#### Scenario: CTC streaming

- **WHEN** a GigaAM v4 CTC model receives audio through the streaming endpoint
- **THEN** committed segments arrive before finalize

#### Scenario: Both variants offered

- **WHEN** the GigaAM v4 entries are listed
- **THEN** RNN-T and CTC are both selectable, with RNN-T as the quality default

### Requirement: Multilingual v2 languages

GigaAM Multilingual v2 SHALL report its 21 supported languages and automatic language selection, and SHALL accept `auto` or any reported tag.

#### Scenario: Explicit language

- **WHEN** a Multilingual v2 model is asked for one of its reported tags
- **THEN** the transcript is produced in that language

#### Scenario: Automatic selection

- **WHEN** a Multilingual v2 model is asked for `auto`
- **THEN** it selects a language and transcribes without a manual tag

#### Scenario: Unknown language

- **WHEN** a request asks for a tag the model does not report
- **THEN** the request fails with `unsupported_language` before inference

### Requirement: Dual-head formatted output

GigaAM v4 and Multilingual v2 SHALL carry the raw and e2e heads and both tokenizers, and a transcription SHALL return the e2e head's cased and punctuated text.

#### Scenario: Formatted transcript

- **WHEN** a dual-head GigaAM model transcribes a sentence with casing and punctuation
- **THEN** the returned text preserves them

#### Scenario: Raw head retained

- **WHEN** the GGUF is inspected
- **THEN** the raw head and tokenizer are present for parity

### Requirement: GigaAM streaming

GigaAM v4 and Multilingual v2 SHALL report streaming on and SHALL emit committed text before the input ends, while a batch run over the same audio remains available.

#### Scenario: Streaming v4

- **WHEN** a GigaAM v4 model receives audio through the streaming endpoint
- **THEN** committed segments arrive before finalize

#### Scenario: Streaming Multilingual v2

- **WHEN** a Multilingual v2 model streams audio in a selected language
- **THEN** committed segments arrive incrementally

### Requirement: Per-model input windows

Each GigaAM model SHALL declare its maximum batch input duration in metadata, and batch runs SHALL be split at that model's window.

#### Scenario: Batch split

- **WHEN** a long file is transcribed with a GigaAM model
- **THEN** every model input is within that model's declared window

#### Scenario: Metadata reports the window

- **WHEN** metadata is requested for either GigaAM model
- **THEN** the response reports that model's maximum input duration
