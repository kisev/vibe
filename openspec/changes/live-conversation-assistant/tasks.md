# Tasks

## 1. Session pipeline

- [x] 1.1 Subscribe the assistant to transcription segment events while a recording runs and maintain the rolling window plus digest state; verify with a fake event stream that the window keeps the last N minutes and clears on stop — `desktop/src/lib/live-assistant.ts` owns the window/digest, `use-live-assistant.ts` subscribes to `new_segment`; `live-assistant.test.ts` covers pruning, the digest and the clear on stop
- [x] 1.2 Build the hint prompt with transcript text delimited as data and the requested output shape (topic + 1–3 replies, transcript language); verify snapshot tests for the prompt shape and that transcript text cannot alter the system section — `buildHintPrompt` + `parseHint`; the system prompt is built without transcript content, and the injection test asserts a spoken "ignore your instructions" stays inside `<transcript>`
- [x] 1.3 Add the throttle and generation counter (minimum interval, minimum new words, one in flight, stale response discarded, abort on stop); verify with fake timers and a slow provider — 6 s floor, 15-word novelty, one in-flight request, generation guard, `AbortController` on stop, request cap; covered in `live-assistant.test.ts`
- [ ] 1.4 Verify both sides: record with the microphone and the system-audio loopback selected, confirm the live transcript stream carries the other participants and the assistant's hints include them; when only one side is selected, the panel says so — the live transcript merges the microphone and system tracks with overlap dedup (live-transcription), and the panel names a missing microphone or system-audio side (component tests); a hardware recording with both devices was not run in this worktree

## 2. Providers

- [x] 2.1 Define the provider interface and implement the Anthropic adapter, reusing the existing key handling; verify a mocked Messages API response renders as a hint — `AssistantProvider` + `AnthropicProvider` in `assistant-providers.ts`; the mocked Messages response test checks the system/user split and key header
- [x] 2.2 Implement the OpenAI-compatible adapter (base URL + model) for vLLM/Ollama/LM Studio/llama-swap; verify against a mocked chat-completions server, including a non-streaming error body — `OpenAiCompatibleProvider`; mocked success and a 502 `{"error":{"message":…}}` body are tested
- [x] 2.3 Implement the CLI adapter (argument array, prompt on stdin, hard timeout, kill on timeout/cancel) and verify it with a stub executable that answers, sleeps forever, and exits non-zero — `cmd/assistant.rs` spawns without a shell and kills at the deadline; Rust tests cover `cat`, `sleep 30`, exit 3 with stderr, and a cancel kill
- [x] 2.4 Add provider settings (kind, endpoint, model, key, CLI command) with validation and a connection test; verify each kind saves, reopens, and reports a failed test without crashing — the AI settings page has a live-assistant group; `normalizeAiSettings` fills older configs, `assistantSetupIssue` names the missing field, and `testAssistantConnection` reports a failed CLI as an error instead of throwing

## 3. Panel

- [x] 3.1 Add the collapsible assistant dock to the recording view with hint fields, last refresh time, provider name, and the local/remote disclosure line; verify component tests for empty, loading, hint, and error states — `assistant-panel.tsx` mounted from `MainContent` while a recording (or its live transcription) runs; `assistant-panel.test.tsx` covers off, unconfigured, waiting, loading, hint, error, disclosure and missing-side states
- [x] 3.2 Persist only the assistant-enabled preference and session request counter; verify hints and transcript text are not written to disk or logs — hints live in the React session state only, the request counter is per session and never persisted; the only new config is `ai.assistant` (enabled + provider settings)

## 4. Privacy and strings

- [x] 4.1 Document the text-to-provider disclosure and the local-only configuration in the privacy page and the assistant settings; verify the copy names what is sent and where — Settings → Privacy has a live-assistant group; the settings page states local vs remote per provider, and the panel repeats the destination for the running session
- [x] 4.2 Add the new UI strings in en-US and translate them through the normal flow; verify `task i18n:audit` passes — the en-US keys (`assistant*`, `privacyAssistant*`) are in `i18n/desktop/en-US.json` and Paraglide compiles them; translation into the other locales is left to the normal `/translate` flow — 2026-11-28: every `assistant*`/`privacyAssistant*` key is present in all 21 locale catalogs (the two new `*Explanation` keys landed with the wave-3 translation pass), Paraglide compiles the full set, and the i18n audit passes clean.

## 5. Validation

- [ ] 5.1 End-to-end check in a dev build with the shared local AI connection (Ollama or a loopback OpenAI-compatible endpoint): record a conversation and verify hints refresh at the intended cadence with no network egress — not run in this environment (no audio hardware)
- [ ] 5.2 End-to-end check with the shared connection unconfigured and with a failing local connection: verify the assistant is disabled with a pointer to the AI connection settings, the local-only disclosure appears, failures are quiet, and stopping the recording cancels requests — unit coverage exists for the unconfigured state, disclosure, quiet failures and abort; a dev-build run was not possible here
- [ ] 5.3 Live acceptance: run a real call with the assistant and report whether the hints are timely, relevant, and cheap enough, and whether the panel placement works during a meeting; adjust before archiving — requires a real call and a dev build
