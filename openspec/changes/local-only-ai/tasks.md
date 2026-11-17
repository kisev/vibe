# Tasks

- [x] 1. Reduce the provider model to Ollama and a loopback-only OpenAI-compatible endpoint, with the shared connection fields summaries, questions and the assistant use.
- [x] 2. Remove the Anthropic provider, remote OpenAI-compatible endpoints and the CLI provider from the settings UI, the adapters and their tests.
- [x] 3. Validate endpoints as loopback at save and at request time; refuse non-loopback hosts with a clear message.
- [x] 4. Migrate stored configurations: drop remote fields, keep AI features off, and show the notice explaining the change.
- [x] 5. Keep the assistant's behaviour settings only (enabled, request cap, timeout) and use the shared connection.
- [x] 6. Update the privacy section and docs to state the local-only boundary.
- [x] 7. Tests: remote host refused, local OpenAI-compatible accepted, old remote config migrated and disabled, one connection used by summaries and hints.
