# Design

## Context

See `proposal.md`. The app's AI features (summaries, questions, the live assistant, dictation) each grew their own provider settings — including remote ones — while nothing about the product needs a remote inference provider.

## Decisions

- **One shared connection.** A single `AiSettings.connection` (provider `ollama` or `openai`, endpoint, model, optional local key) serves every AI feature; assistant-specific settings shrink to behavior only (enabled, request cap, timeout). One settings surface, one migration.
- **Local by construction, not by convention.** The endpoint is validated to loopback at save time (the settings row refuses a non-loopback host) and asserted again at request time in both adapters, so an edited config file or a stale preference cannot smuggle in a remote endpoint.
- **Legacy shapes migrate once.** The old per-feature provider blocks (Anthropic key, base URL, CLI command) are read by a normalizer that folds them into the shared connection or drops them, writes the migrated settings back on boot, and toasts that the migration ran. The types survive only in the migration code; the Rust assistant command was deleted outright.
- **The privacy statement stays one sentence.** The settings page, the site's privacy policy and the summarize docs all state that transcript text never leaves the machine through the app.
