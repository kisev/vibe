# Spec Delta

## ADDED Requirements

### Requirement: VAD model is selectable

The system SHALL plan chunks with the selected VAD model, offering Silero v6.3, MarbleNet v2.0 and Nemotron-3, and SHALL default to Nemotron-3.

#### Scenario: Default VAD

- **WHEN** no VAD choice has been made
- **THEN** the planner uses Nemotron-3

#### Scenario: Silero selected

- **WHEN** the user selects Silero v6.3
- **THEN** chunk planning uses Silero and the resulting plan is deterministic

#### Scenario: MarbleNet selected

- **WHEN** the user selects MarbleNet v2.0
- **THEN** chunk planning uses MarbleNet and the resulting plan is deterministic

### Requirement: Plans exist for every bounded run

When an engine with an input bound transcribes without a diarization model, the system SHALL still build a chunk plan from detected speech, so planned chunking, cache reuse, and resume apply to every bounded run; speaker attribution SHALL follow overlap matching as it does without a plan.

#### Scenario: Bounded engine without diarization

- **WHEN** a 40-minute recording is transcribed with a VAD model but no diarization model
- **THEN** a plan exists and every model input is within the engine's bound

#### Scenario: Cache works without diarization

- **WHEN** the same recording is transcribed twice with the cache root configured and no diarization model
- **THEN** the second run reuses the cached chunk results

### Requirement: Streaming bypasses chunk planning

A streaming run SHALL process live audio without an external chunk plan, while a batch run over the same model SHALL still respect the model's window.

#### Scenario: Long live stream

- **WHEN** a GigaAM or Nemotron model streams audio longer than its batch window
- **THEN** the stream keeps transcribing without planner chunks

#### Scenario: Batch keeps the bound

- **WHEN** the same model transcribes a long file in batch mode
- **THEN** every input stays within its declared window

## MODIFIED Requirements

### Requirement: Engine input bound

The system MUST NOT send a model more than its declared maximum input duration. The bound SHALL be configurable per request and SHALL default to the engine's documented limit.

#### Scenario: GigaAM bound

- **WHEN** a GigaAM v4 model processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: GigaAM v4 CTC bound

- **WHEN** GigaAM v4 CTC processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: Multilingual v2 bound

- **WHEN** a GigaAM Multilingual v2 model processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: Parakeet Ultra bound

- **WHEN** a Parakeet Ultra model processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: Nemotron Unified bound

- **WHEN** Nemotron Labs Unified processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: Nemotron 3.5 bound

- **WHEN** Nemotron 3.5 ASR Streaming processes a 40-minute recording with the default setting
- **THEN** every model input is at most that model's declared window

#### Scenario: Custom bound

- **WHEN** a request sets a chunk duration smaller than the engine bound
- **THEN** every chunk respects the smaller value

#### Scenario: Bound larger than the engine allows

- **WHEN** a request sets a chunk duration larger than the engine's maximum
- **THEN** the request fails with a validation error naming the allowed maximum

### Requirement: Maximum input is discoverable

The system SHALL report each engine's maximum input duration through model metadata so that clients can validate a requested chunk duration before starting a run.

#### Scenario: Metadata reports the bound

- **WHEN** metadata is requested for a GigaAM model
- **THEN** the response reports that model's maximum input duration

#### Scenario: Metadata reports the Parakeet bound

- **WHEN** metadata is requested for Parakeet Ultra
- **THEN** the response reports its maximum input duration

#### Scenario: Metadata reports the Nemotron bound

- **WHEN** metadata is requested for either Nemotron ASR model
- **THEN** the response reports that model's maximum input duration

#### Scenario: Client validation

- **WHEN** a client requests a chunk duration above the reported maximum
- **THEN** the request is rejected before any audio is processed

## REMOVED Requirements

### Requirement: Plans exist without diarization

**Reason**: The Whisper exemption scenario names a family retired with the C++ engine; with every bundled model bounded and planned, the requirement is re-specified without the exemption.

**Migration**: Use `Plans exist for every bounded run` in `long-form-chunk-planning`.

### Requirement: Whisper keeps its long-form path

**Reason**: Whisper is no longer a supported ASR family.

**Migration**: Use the per-model window in `asr-engines/gigaam`; streaming runs bypass the planner.
