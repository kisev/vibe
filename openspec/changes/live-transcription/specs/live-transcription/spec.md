# Spec Delta

## Purpose

While a meeting records, speech becomes committed text within seconds, and the live loop exposes that transcript as a stream for features such as the live assistant. Everything runs on the machine.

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

### Requirement: The live transcript stream is exposed

The live loop SHALL expose the committed live transcript stream, with the current topic and the current text, for features such as the live assistant. How hints are requested, throttled and capped is specified by the live-assistant capability.

#### Scenario: The assistant consumes the stream

- **WHEN** new speech is committed during a recording
- **THEN** the topic and current text are available on the live transcript stream, and the live assistant requests hints under its own capability's rules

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
