# Proposal

## Why

The app transcribes meetings, but help arrives after the call: summaries and questions are asked about a finished transcript. Live transcription now commits speech to a live transcript while the meeting runs, and the app already has one shared local AI connection (Ollama, or an OpenAI-compatible endpoint on loopback, per local-only-ai) plus prompts, so the material for a live assistant — "what is being discussed, what should I answer" — is already flowing through the product on the machine. What is missing is a panel that consumes it while the meeting is still running.

## What Changes

- A live assistant panel during recording: the committed live transcript stream produced by the live-transcription capability feeds hint requests, and the shared local AI connection returns short, refreshed hints — the current topic and a suggested reply.
- The assistant is a consumer of the shared local AI connection, not a provider chooser: it offers only behaviour settings — enabled, request cap, timeout — and no Anthropic, remote-endpoint or CLI-executable providers. The provider contract is owned by the local-only-ai capability.
- Both sides of the conversation are heard: the live transcript stream already merges the microphone with the system-audio loopback (live-transcription), so the transcript the assistant reads carries the user and the other participants; the panel names a missing side when only one is captured.
- Audio never leaves the device: recognition stays on the machine; only transcript text is sent, and only to the local AI connection. The session states that the provider is local.
- Hint requests run on a bounded cadence (minimum interval and minimum new speech), one in flight at a time, capped per session, cancelled when the recording stops; connection failures are quiet and never affect the recording.
- Hints are advisory and ephemeral: nothing is written into the transcript, nothing is sent on the user's behalf, and the panel is off until enabled.

## Capabilities

### New Capabilities

- `live-assistant`: the in-recording hint panel, its use of the shared local AI connection, hint-request cadence and cancellation rules, privacy boundary, and failure isolation.

### Modified Capabilities

## Impact

- Desktop: the assistant subscribes to the live transcript stream from live-transcription, a new assistant panel/dock, assistant behaviour settings, prompt templates, i18n.
- AI layer: hint requests reuse the single shared local AI connection; no new provider kinds are introduced.
- No server API change; no audio upload path is introduced.
- Privacy documentation: transcript text stays on the machine.
