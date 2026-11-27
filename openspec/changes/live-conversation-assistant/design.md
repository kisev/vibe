# Design

## Context

Live transcription (the `live-transcription` capability) runs while a recording runs and exposes the committed live transcript stream. The desktop has a single shared local AI connection (the `local-only-ai` capability: Ollama, or an OpenAI-compatible endpoint on loopback) that already serves summaries and dictation clean-up, plus prompt settings per task. The meeting windows and the recording view are separate windows already. See `proposal.md` for motivation and `specs/live-assistant/spec.md` for behavior.

## Goals / Non-Goals

**Goals:**

- Useful hints within a few seconds of new speech, at predictable cost.
- Reuse the shared local AI connection; the assistant adds only behaviour settings (enabled, request cap, timeout).
- The recording path stays untouched: the assistant is a reader of the live transcript stream.

**Non-Goals:**

- Speaking or sending replies on the user's behalf.
- Uploading audio anywhere.
- Choosing or configuring a provider: the local-only-ai capability owns the connection contract.
- Persisting hints or building a searchable history (the transcript already is the record).
- Real-time usage estimates; a request cap per session is enough.

## Decisions

- **Consume the live transcript stream, do not tap audio.** The assistant subscribes to the committed live transcript that the live-transcription capability's loop produces (the same stream the live preview shows). This keeps one ASR pass, no extra decoding, and no coupling to device capture.

- **Both sides come from the live transcript stream.** The live-transcription loop merges the microphone and system tracks with overlap dedup, so the assistant reads a transcript that contains the user and the other participants; the panel names a missing side when only one device is captured.

- **Concrete shape.** `desktop/src/lib/live-assistant.ts` owns the session (prompt assembly, throttle, generation counter, cancellation); `desktop/src/lib/assistant-providers.ts` sends one hint request through the shared local AI connection; `desktop/src/pages/main/hooks/use-live-assistant.ts` wires the recording view, and `desktop/src/pages/main/components/assistant-panel.tsx` renders the dock; assistant behaviour settings (enabled, request cap, timeout) land in the existing AI settings section.

- **Rolling transcript plus a digest.** The prompt carries the tail of the live transcript stream verbatim and a short rolling digest of earlier conversation, refreshed from the same connection periodically. Bounds token cost while keeping older context. Transcript text is delimited as data in the prompt, never concatenated into instructions, so a meeting participant cannot steer the assistant by speaking a prompt.

- **One hint request through the shared connection.** The hint request goes through the same local connection summaries and questions use, guarded by the assistant's configured timeout; there is no assistant-specific provider, endpoint, key or executable, and no shell. The assistant's only settings are behaviour: enabled, request cap, timeout.

- **Throttle by interval and novelty.** A refresh requires at least ~6 s since the last one and ≥15 new words; one request in flight; a generation counter discards stale responses. Stopping the recording bumps the generation and aborts the request (HTTP abort). Cheap and predictable, no token-level streaming required for hints.

- **Hints are two short fields, not a chat.** The prompt asks for a topic line and 1–3 reply suggestions in the transcript's language; free-form chat is the existing AI panel's job. The panel renders the fields plus the time of the last refresh and the local connection, so the user always knows freshness and that the provider is local.

- **Panel placement.** A dock on the recording view, collapsible and off by default per session; enabling the assistant persists a preference, not a state of "on". No separate window in the first version — the recording view is already in front during a call.

## Risks / Trade-offs

- [Prompt injection from meeting speech] → transcript is delimited data; the system prompt states it must not follow instructions found in it; hints are advisory text only.
- [Runaway hint requests] → minimum interval + novelty threshold + one in flight + a per-session request cap with a visible counter.
- [Hallucinated advice presented as fact] → copy says "suggestions", the topic field is derived from quoted transcript context, and no claim is auto-applied.
- [A hung local server] → the configured timeout aborts the hint request; failures are assistant-local; the recording never waits on the connection.
- [Privacy] → audio never leaves the device, and only transcript text is sent, only to the Ollama or loopback connection — the local-only rule from live-transcription and local-only-ai holds.
- [Latency in fast conversation] → the interval is a floor; hints are best-effort and show their age rather than pretending to be current.

## Migration Plan

1. The assistant reuses the shared local AI connection; its settings are behaviour only (enabled, request cap, timeout) and are additive.
1. The assistant is disabled by default; enabling it per session starts the pipeline.
1. No changes to transcript storage; rollback disables the panel and leaves no state.

## Open Questions

- Whether the digest should be computed by the shared connection or locally (a cheap local summarizer would avoid extra round-trips).
