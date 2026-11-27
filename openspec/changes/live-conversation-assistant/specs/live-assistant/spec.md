# Spec Delta

## Purpose

A live assistant that reads the live transcript stream produced while a recording runs and periodically offers what the conversation is about and how the user might respond, using the app's shared local AI connection.

## ADDED Requirements

### Requirement: Hints during a recording

While a recording runs with the assistant enabled, the application SHALL derive hints from the live transcript stream produced by the live-transcription capability and show them in the recording view. The assistant SHALL NOT alter the recording, the live transcript, or the configured transcription options.

#### Scenario: A meeting in progress

- **WHEN** a recording is running with the assistant on and new speech is committed to the live transcript stream
- **THEN** the panel shows the current topic and a suggested reply derived from that speech

#### Scenario: Both sides

- **WHEN** the live transcript stream carries the microphone and the system-audio loopback sides
- **THEN** the hints are derived from both sides, and the panel names a missing side when only one is recorded

#### Scenario: Silence

- **WHEN** no new speech has been committed since the last hint
- **THEN** no hint request is made and the previous hints stay visible

### Requirement: The assistant uses the shared local AI connection

The assistant SHALL use the app's single local AI connection, as specified by the local-only-ai capability: Ollama, or an OpenAI-compatible endpoint on loopback. The assistant SHALL offer only behaviour settings — enabled, request cap, timeout. It SHALL NOT offer the Anthropic API, remote endpoints, or CLI-executable providers, and SHALL NOT start a session without a working connection.

#### Scenario: Assistant settings

- **WHEN** the person opens the assistant settings
- **THEN** only behaviour settings are shown, and the provider comes from the shared AI connection

#### Scenario: No connection configured

- **WHEN** the shared AI connection is not configured
- **THEN** the assistant is disabled with a pointer to the AI connection settings

### Requirement: Only text is disclosed, to the local AI connection

Audio SHALL never leave the device for the assistant. Only transcript text SHALL be sent, and only to the local AI connection, never a remote service — the local-only rule specified by the live-transcription and local-only-ai capabilities holds. The session SHALL state that the provider is local.

#### Scenario: Session disclosure

- **WHEN** a session is running
- **THEN** the panel states that the provider is local and that only transcript text is sent to it

### Requirement: Bounded cadence and cancellation

Hint requests SHALL be throttled by a minimum interval and a minimum amount of new speech, with at most one request in flight and no more than the configured request cap for the session. A response that arrives after a newer request has started SHALL be discarded. Stopping the recording SHALL cancel the in-flight request.

#### Scenario: Fast speech

- **WHEN** the live transcript grows quickly
- **THEN** at most one hint request is in flight and refreshes respect the minimum interval

#### Scenario: Recording stops

- **WHEN** the user stops the recording
- **THEN** the in-flight assistant request is cancelled and no further hints are requested

### Requirement: Failures stay out of the recording

A connection error, timeout, or malformed answer SHALL be shown as a quiet assistant-level notice and SHALL NOT stop the recording, the live transcription, or the ability to start another session.

#### Scenario: The connection fails mid-session

- **WHEN** the local AI connection fails during a session
- **THEN** the panel shows the failure and the recording continues unaffected
