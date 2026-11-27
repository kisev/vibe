# Proposal

## Why

The live assistant exists but has no live input: during a recording the app captures audio and transcribes after the stop, so the panel can never show what is being discussed while the meeting runs. The person asked for an assistant that is always visible, says what the conversation is about, detects questions addressed to them and helps answer — the missing piece is a real-time transcription source.

## What Changes

- Enabling the live assistant requires a streaming-capable speech-to-text model from the catalog. Enabling it starts live transcription together with the recording; without a streaming model the assistant stays off and the settings say which model to download.
- A VAD-gated live loop transcribes short windows of the running recording with the streaming model while it is being captured, deduplicates the overlap between windows, and commits utterances to a rolling transcript.
- The committed rolling transcript is exposed as the live transcript stream (topic and current text) for the assistant to build hints on; how hints are requested, throttled and capped is specified by the live-assistant capability.
- Context providers get an interface: the assistant prompt is assembled from the transcript, the meeting metadata, and, later, RAG sources, skills or MCP tools. This change implements the interface and the transcript/provider part only.
- Resource-light defaults: VAD-gated, one transcription request in flight, a bounded window and a per-session request cap.

## Capabilities

- `live-transcription` (new): how speech becomes live text during a recording, and how the committed live transcript stream is exposed for features such as the live assistant.

## Impact

The recording pipeline, the server transcription request path, the live-assistant hook and panel, the AI settings section and the model catalog gating.

## Non-Goals

- True incremental decoding with partial hypotheses inside one utterance: this change uses VAD-windowed transcription; partial-token streaming is a later refinement.
- RAG, skills, MCP or web lookup: the interface is defined, the integrations are not.
- Sending any audio or text to a remote service: the existing local-only rule holds.
