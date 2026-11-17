# Proposal

## Why

The app promises local transcription and keeps audio and transcripts on the device. The AI features broke that promise: they offered the Anthropic API, any OpenAI-compatible endpoint, and an arbitrary CLI executable, so a transcript could leave the machine through a remote provider. The live assistant also duplicated the AI connection settings that summaries and questions already used.

## What Changes

- The only AI providers are local: Ollama and an OpenAI-compatible API reachable on loopback (vLLM, LM Studio, llama.cpp server, Ollama's own OpenAI API). A host that is not localhost/127.0.0.1/::1 is refused.
- The Anthropic API provider, remote OpenAI-compatible endpoints and the arbitrary CLI provider are removed. No API key field for a remote service remains; a local endpoint may still take its optional key.
- One AI connection serves summaries, questions and the live assistant. The assistant keeps only its behaviour settings (enabled, request cap, timeout).
- Existing configurations that point at a remote service or a CLI are migrated: the remote fields are dropped, AI tasks and the assistant stay off until a local connection is configured, and the person sees why.
- The privacy documentation states that no AI provider leaves the device.

## Capabilities

- `local-only-ai` (new): which AI providers the app accepts, where their data goes, and how the shared connection is configured.

## Impact

The AI settings model and migration, the settings → AI and privacy sections, the summary/question and live-assistant clients, and their tests.

## Non-Goals

- Bundling a local model or a model runner.
- Providing remote inference behind a warning: the user asked to remove it entirely.
- Changing how transcripts are exported for external processing.
