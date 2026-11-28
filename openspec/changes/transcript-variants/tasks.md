# Tasks

## 1. Data model and migration

- [x] 1.1 Introduce the meeting record: source identity (recording id, otherwise media path and capture date), a transcript index with `{id, createdAt, modelPath, language, options}`, and an active variant.
- [x] 1.2 Move transcripts into `transcripts/` per meeting and migrate the existing `transcript.vibe.json` to the first variant without deleting data; verify a single-transcript install upgrades cleanly.
- [x] 1.3 Group existing duplicate transcripts by source and capture date into one meeting with all variants, newest active.

## 2. List and right pane

- [x] 2.1 Make the left menu read meetings, one row per meeting, with no row created by a re-transcription.
- [x] 2.2 Add the variant selector to the right pane (model, language, date, active mark) and drive the transcript view and exports from the active variant.
- [x] 2.3 Add the re-run action with model, language and options; append the finished transcript as a variant and keep the meeting row stable.
- [x] 2.4 Handle a variant whose file is missing: mark it unavailable in the selector instead of hiding it.

## 3. Comparison

- [x] 3.1 Align two variants' segments by time and mark differing text, read-only.
- [x] 3.2 Verify the comparison on a meeting transcribed twice with different models.

## 4. Speakers per variant

- [x] 4.1 Keep speaker names, match memory and excerpts per variant; the speaker panel operates on the active variant.
- [x] 4.2 Verify that remembering a voice in one variant strengthens the shared profile, while another variant keeps its own names.

## 5. Validation and docs

- [x] 5.1 Tests: meeting grouping, migration, variant switch, re-run append, comparison alignment, per-variant names.
- [x] 5.2 Docs: what a meeting is, what a variant is, how to re-run and compare, and what deletion removes.
- [x] 5.3 Acceptance: one meeting row, a second transcription as a variant, a comparison, and speaker naming in each variant.
- [x] 5.4 Deleting a transcription keeps the meeting: folder, audio, tracks and video stay, and the last deletion leaves a recording ready to transcribe.

## 6. Deletion reliability and feedback

- [x] 6.1 Check every delete call's result (the row menu, the in-view variant delete, and delete-all) and surface a named error toast when a removal fails, keeping the row; verify component and store tests cover the failed path — 2026-11-28: both row-menu actions (`recents-sidebar.test.tsx`) and the variant-bar delete (`meeting-variants.test.tsx`) check the result and toast `deleteTranscriptionFailed`/`deleteMeetingFailed` with `deleteFailedInUse`, leaving the row and notifying nothing; the store side is pinned by `transcripts-store.test.ts` (a refused removal is reported false after the one retry). Delete-all already checked its result before this change (`settings/sections/transcription.tsx` toasts `deleteAllProjectsFailed` with the count); that file belongs to the parallel settings wave, so its own test is left to that wave.
- [x] 6.2 Release the app's own holds before deleting: stop the player-bar audio element and any excerpt playback for that meeting, then retry the removal once; verify deleting right after listening succeeds and a store test covers the locked-file path — 2026-11-28: `deleteWithPlaybackHoldsReleased` (transcripts-store) releases the meeting's holds, waits `PLAYBACK_RELEASE_SETTLE_MS`, releases again and retries once — and only the media-touching removals go through it: the meeting delete (the row menu asserts release→remove→release→remove) and the Settings delete-all sweep (releases every meeting's holds and settles first). A variant-only removal deletes just the record file and deliberately does not release — the meeting's media, what the player holds, stays open, and a released element never re-attaches by itself. The player bar drops the element, its ref and its listeners and re-arms lazily from the unchanged source on the next play or seek (the rate hook re-applies its settings to the fresh element); the speaker excerpts re-create their audio per play; the video dialog closes on the release and revalidates on reopen. The store tests cover the locked-then-freed and stays-locked paths, and a rejection counts as a failed attempt.
- [x] 6.3 Split the row menu's delete into the two actions the dialogs promise — delete one transcript variant (the meeting row stays) and delete the meeting with its media (the row goes) — with localized confirmations naming exactly what is removed; verify the sidebar tests and the dialog copy in every locale — 2026-11-28: the row menu offers Delete transcription (disabled with no variants, confirms `deleteTranscriptionBody`, removes the active variant through the open job or the store) and Delete meeting (confirms `deleteTranscriptBody`, titled `deleteRecording` for a recording with none), covered by `recents-sidebar.test.tsx`. The six new keys are translated in all 21 locale catalogs (parity exact, placeholders intact), and the orphaned `deleteTranscript` key is pruned from every catalog alongside the rename.
- [x] 6.4 Close the open meeting's session view when its meeting is deleted; verify the session returns to the empty state with no playback references left — 2026-11-28: every deletion announces itself through the store change, and the queue closes the jobs of meetings whose folder no longer exists (`vanishedMeetingFolders` + `closeMeetings`), clearing the selection so the session falls back to the empty state — the player bar and the speakers panel unmount with the view, and the meeting's remembered tracks are dropped. Covers the row menu, Settings' delete-all and a folder removed by hand; `use-transcribe-queue.test.ts` renders the hook and pins the empty state.
- [x] 6.5 Update `docs/how-to/work-with-meeting-variants.md` with the two delete actions and the failure behavior; verify the documented flows run as written — 2026-11-28: the "What deletion removes" section now names both row-menu actions, the variant-bar delete, delete-all, the release-then-retry behavior, the named failure with the row kept, and the closing of the open session; every documented flow is pinned by a test named above, and delete-all's failure toast was verified against the settings section's code.
