# Tasks

- [x] 1. Server: add a residency value to the model-load response (`vibe-server`), set from the engine's own knowledge of whether the model was already loaded; no request field needed.
- [x] 2. Desktop: carry the value into each comparison column, treating an absent field as unknown, and show it beside the time.
- [x] 3. Tests: server unit test for both answers, desktop test for the three column states.
- [x] 4. Remove the residency risk from `model-comparison`'s design, since the note it promised now exists.
- [x] 5. The server line gets its own release with the field before the desktop relies on it; note that in the release tasks.
- [ ] 6. Cut the server release that carries the load-response residency field and advance `.server-version` — the release ordering (server first, then the app) must land before the next app release, or every released-server install keeps reporting the load state as unknown; verify from an updated install that a comparison run reports "loaded" or "resident" instead of "unknown"
