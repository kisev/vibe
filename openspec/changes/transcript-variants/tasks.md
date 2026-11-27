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

- [ ] 6.1 Check every delete call's result (the row menu, the in-view variant delete, and delete-all) and surface a named error toast when a removal fails, keeping the row; verify component and store tests cover the failed path
- [ ] 6.2 Release the app's own holds before deleting: stop the player-bar audio element and any excerpt playback for that meeting, then retry the removal once; verify deleting right after listening succeeds and a store test covers the locked-file path
- [ ] 6.3 Split the row menu's delete into the two actions the dialogs promise — delete one transcript variant (the meeting row stays) and delete the meeting with its media (the row goes) — with localized confirmations naming exactly what is removed; verify the sidebar tests and the dialog copy in every locale
- [ ] 6.4 Close the open meeting's session view when its meeting is deleted; verify the session returns to the empty state with no playback references left
- [ ] 6.5 Update `docs/how-to/work-with-meeting-variants.md` with the two delete actions and the failure behavior; verify the documented flows run as written
