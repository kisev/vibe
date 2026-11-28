# Design

## Context

See `proposal.md`. An aborted file transcription could leave its abort listener registered after the command returned, so a later event still fired into a dead closure.

## Decisions

- **Ownership, not cleanup calls.** A `UnlistenOnDrop` guard owns the unlisten closure and calls it exactly once on drop, mirroring the `TempAudio` guard in the same file — every return path from the command (success, `?` propagation, early errors) drops the guard, so no call site has to remember to clean up.
- **Register before the long work.** The listener is registered before the preprocessing pass so an abort during preprocessing is still honored, and the guard is bound for the whole command body immediately after.
- **The abort flag stays shared.** The guard and the command share the `AtomicBool`; the loop checks it between stages, and the listener only flips it — one state, two views.
