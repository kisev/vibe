# Tasks

## 1. Data model and migration

- [ ] 1.1 Introduce the meeting record: source identity (recording id, otherwise media path and capture date), a transcript index with `{id, createdAt, modelPath, language, options}`, and an active variant.
- [ ] 1.2 Move transcripts into `transcripts/` per meeting and migrate the existing `transcript.vibe.json` to the first variant without deleting data; verify a single-transcript install upgrades cleanly.
- [ ] 1.3 Group existing duplicate transcripts by source and capture date into one meeting with all variants, newest active.

## 2. List and right pane

- [ ] 2.1 Make the left menu read meetings, one row per meeting, with no row created by a re-transcription.
- [ ] 2.2 Add the variant selector to the right pane (model, language, date, active mark) and drive the transcript view and exports from the active variant.
- [ ] 2.3 Add the re-run action with model, language and options; append the finished transcript as a variant and keep the meeting row stable.
- [ ] 2.4 Handle a variant whose file is missing: mark it unavailable in the selector instead of hiding it.

## 3. Comparison

- [ ] 3.1 Align two variants' segments by time and mark differing text, read-only.
- [ ] 3.2 Verify the comparison on a meeting transcribed twice with different models.

## 4. Speakers per variant

- [ ] 4.1 Keep speaker names, match memory and excerpts per variant; the speaker panel operates on the active variant.
- [ ] 4.2 Verify that remembering a voice in one variant strengthens the shared profile, while another variant keeps its own names.

## 5. Validation and docs

- [ ] 5.1 Tests: meeting grouping, migration, variant switch, re-run append, comparison alignment, per-variant names.
- [ ] 5.2 Docs: what a meeting is, what a variant is, how to re-run and compare, and what deletion removes.
- [ ] 5.3 Acceptance: one meeting row, a second transcription as a variant, a comparison, and speaker naming in each variant.
