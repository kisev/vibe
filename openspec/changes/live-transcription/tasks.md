# Tasks

- [x] 1. Gate the live assistant on a streaming-capable catalog model: settings toggle, missing-model state with a download action, and the recording start carrying the selected streaming model.
- [x] 2. Add the live loop: VAD-gated windows of the running recording's microphone and system tracks, transcribed through the existing server request with the streaming model, one request in flight, bounded window and cadence.
- [x] 3. Commit utterances: overlap matching against the last committed text, ordered rolling transcript, duplicate suppression between the microphone and system tracks.
- [x] 4. Feed the assistant from the rolling transcript: expose the committed stream (topic and current text) with freshness shown; how hints are requested, throttled and capped is the live-assistant capability's contract.
- [x] 5. Question detection: prompt contract and the cheap heuristic, a marked hint for questions addressed to the person.
- [x] 6. Context provider interface: ordered blocks (transcript, meeting; extension points for rag, skills, mcp) with no change to the panel contract.
- [x] 7. Tests: gating on the model, window/overlap commit, one-in-flight, question marking, and the slow-model freshness state.
- [ ] 8. Acceptance is left for the person: a real meeting with the assistant on, hints appear during the call and a question is flagged.
