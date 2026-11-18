# Spec Delta

## Purpose

While a meeting records, speech becomes committed text within seconds, and the live assistant reads that text to say what is being discussed and whether a question is addressed to the person. Everything runs on the machine.

## ADDED Requirements

### Requirement: The live assistant requires a streaming model

Enabling the live assistant SHALL require a streaming-capable speech-to-text model from the catalog, and SHALL start live transcription with the recording. Without that model the assistant SHALL stay off and name the model to download.

#### Scenario: No streaming model installed

- **WHEN** the person turns the live assistant on without a streaming model
- **THEN** it stays off and the settings say which model to install

### Requirement: Speech becomes committed text during recording

While a recording runs, the app SHALL transcribe VAD-gated windows of the captured speech with the streaming model and commit utterances to a rolling transcript, dropping the overlap between windows so a phrase is committed once. The final transcript SHALL still come from the mixed audio after the stop.

#### Scenario: A speaker talks for a minute

- **WHEN** speech continues during a recording
- **THEN** committed utterances appear within seconds, in order, without repeated phrases at window boundaries

### Requirement: The assistant reads the live transcript

The assistant SHALL show a persistent window with the current topic and a suggested reply, refreshed when new speech is committed, and SHALL flag hints that answer a question addressed to the person.

#### Scenario: A question is asked

- **WHEN** the live transcript contains a question addressed to the person
- **THEN** the hint is marked as an answer to that question

### Requirement: Context providers are an extension point

The assistant prompt SHALL be assembled from ordered context blocks, with the transcript and meeting metadata supplied by this change, and named extension points for later RAG, skills and MCP tools.

#### Scenario: A later source is added

- **WHEN** a new context provider is registered
- **THEN** its block joins the prompt without changing the panel or the request contract

### Requirement: Live work stays bounded and local

The live loop SHALL keep at most one transcription request in flight, use a bounded window and cadence, respect the per-session request cap, and SHALL NOT send audio or text outside the machine.

#### Scenario: The local model is slow

- **WHEN** a live request takes longer than the cadence
- **THEN** no second request is queued and the panel shows the last committed time
