# Design

## Context and references

Real-time transcription pipelines in the open source converge on the same shape: capture 16 kHz mono, gate speech with VAD, decode short windows with an incremental/streaming model, and commit text by utterance while partial hypotheses stay ephemeral. WhisperLive streams PCM over a socket, applies optional Silero VAD and returns partial and committed segments; RealtimeSTT runs WebRTC/Silero VAD, uses a Nemotron streaming model for live hypotheses and a stronger model for the final transcript, and bounds latency with tail-anchored previews. Meetily (a Tauri meeting assistant) captures microphone and system audio locally, transcribes on-device and asks a local Ollama model for meeting output, keeping audio on the machine. The common lesson: the live window is cheap and replaceable; the committed utterance is what the assistant reads.

- WhisperLive: <https://github.com/collabora/WhisperLive>
- RealtimeSTT: <https://github.com/KoljaB/RealtimeSTT>
- Meetily: <https://github.com/Zackriya-Solutions/meeting-minutes>

## Decisions

- **The streaming model is a requirement, not an option.** Enabling the assistant selects a streaming-capable catalog entry (Nemotron-3.5-ASR-Streaming 0.6B first); if it is not installed the toggle explains that and offers the model, instead of running a silent panel.
- **VAD-windowed transcription first.** The recorder already writes its tracks continuously; every few seconds the live loop takes the newest speech window (a VAD-gated slice, ~20 s), transcribes it with the streaming model through the existing server request, and matches its start against the last committed utterance to drop the overlap. This reuses the file transcription path and keeps one request in flight; true incremental decoding with partial hypotheses is a later refinement.
- **The microphone track is the live source, the mix stays the archive.** Live text comes from the device track that carries the person's own voice plus the system track when it exists; the two are merged with overlap dedup so a remote voice heard twice is committed once. The final transcript still comes from the mix after the stop.
- **One rolling window, exposed as a stream.** The live loop keeps the rolling transcript of committed utterances and exposes it (topic and current text) for features such as the live assistant; when a hint request is sent, how many run at once and the cap are the live-assistant capability's rules.
- **Question detection is a prompt contract plus a cheap heuristic.** The prompt asks for a `QUESTION: yes/no` line when the last utterances contain a question addressed to the person (second person, interrogative, name); the panel highlights those hints. The heuristic marks the obvious cases before the model answers.
- **Context providers are an interface now.** The assistant prompt is assembled from ordered context blocks (`transcript`, `meeting`, later `rag`, `skills`, `mcp`); this change supplies the first two and leaves the others as named extension points, so a later change adds tools without touching the panel.
- **Resource-light:** VAD-gated, 5 s cadence, 20 s window, one request in flight, the existing per-session request cap, and the smallest streaming model by default.

## Risks / Trade-offs

- [Windowed transcription repeats words at boundaries] → overlap matching against the last committed utterance; a mismatch commits the tail rather than dropping speech.
- [A slow local model lags behind speech] → one in-flight request, cadence by new words, and the panel shows freshness instead of claiming real time.
- [Two tracks duplicate a voice] → merge with overlap dedup; the panel attributes text to the committed utterance, not to a device.
- [Question detection is wrong in either direction] → hints are advisory and never sent; the heuristic only highlights, the model decides.
