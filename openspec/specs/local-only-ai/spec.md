# local-only-ai Specification

## Purpose

The app's AI features run only against services on the same machine. A transcript, a hint or a summary never leaves the device through the app, and the AI settings offer only local providers.

## Requirements

### Requirement: AI providers are local only

The app SHALL offer only local AI providers: Ollama, and an OpenAI-compatible API whose host is loopback (localhost, 127.0.0.1 or ::1). It SHALL refuse a non-loopback endpoint and SHALL NOT offer the Anthropic API, remote OpenAI-compatible endpoints, or an arbitrary CLI executable.

#### Scenario: A remote endpoint is entered

- **WHEN** the person enters a host that is not loopback
- **THEN** the app refuses it and explains that only local services are supported

#### Scenario: A local OpenAI-compatible server

- **WHEN** vLLM, LM Studio or llama.cpp serves on localhost
- **THEN** it can be selected with its base URL and model, and summaries and hints use it

### Requirement: One connection serves every AI feature

Summaries, questions and the live assistant SHALL share one AI connection (provider, endpoint, model, optional local key); the assistant SHALL keep only behaviour settings such as enabled, request cap and timeout.

#### Scenario: Changing the local model

- **WHEN** the person selects another local model
- **THEN** summaries, questions and live hints all use it without a second configuration

### Requirement: Remote configurations do not survive

A stored configuration pointing at a remote service or a CLI SHALL be migrated: the remote fields are dropped, AI tasks and the assistant stay off, and the person sees a notice explaining that the previous provider is no longer supported.

#### Scenario: An old remote setup

- **WHEN** the app opens with a configuration that used a remote provider
- **THEN** no request is made to it, the AI features are off, and the notice names the reason

### Requirement: Privacy states the local-only boundary

The privacy documentation SHALL state that AI features use local services only and that no transcript leaves the device through the app.

#### Scenario: Reading the privacy page

- **WHEN** a person opens the privacy section
- **THEN** it says the AI features are local-only
