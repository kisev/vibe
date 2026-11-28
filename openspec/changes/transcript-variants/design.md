# Design

## Context

A transcript lives in a project folder as `transcript.vibe.json` next to the media copy. Re-transcribing the same media writes another project folder, and the left menu is a list of those folders. Voice profiles and speaker names are stored per transcript record.

## Decisions

- **The meeting is the identity, the transcript is a variant.** A meeting is keyed by its source: the recording id when the app recorded it, otherwise the media path and capture date. The left menu reads meetings, not transcript files.
- **Variants are records under the meeting.** The project folder gains a `transcripts/` directory; each variant is a transcript record with metadata `{id, createdAt, modelPath, language, options}`. The meeting keeps an index naming the active variant. The existing `transcript.vibe.json` migrates to the first variant, so no data is rewritten destructively.
- **The right pane is variant-aware.** A selector lists the meeting's variants by model, language and date; the active one drives the transcript view and every export. The re-run action uses the existing transcription queue and appends a variant instead of creating a meeting.
- **Comparison is a view, not a merge.** Two variants align by time: segments pair on overlapping spans, identical text recedes, and differences are marked. The comparison is read-only and never changes either record.
- **Speaker work stays per variant.** Each variant keeps its own speaker names, memory and embeddings; matching runs when the variant becomes active. Voice profiles are shared across variants, so naming a speaker in one run strengthens the same profile the next run matches.
- **Migration groups existing duplicates.** Transcripts whose source path and capture date match become variants of one meeting; the newest stays active. A transcript with no sibling becomes a one-variant meeting. Nothing is deleted; the folder layout changes and the old record is kept until the migration succeeds.
- **Deletion has two levels.** Deleting a variant removes its record and its temp excerpts and never deletes the meeting: the folder, the media copy, the device tracks and the video stay, and with no variants left the meeting opens as a recording ready to transcribe. Deleting a meeting removes the folder and everything in it, with the existing confirmation.
- **Deletion feedback is event-driven and re-arms lazily.** Media-touching removals release the app's own file holds first: one window event carries the meeting folder, every playback surface (the player bar, the speaker excerpts, the video dialog) matches it, drops its element and retries the removal once after a settle window. The release never re-attaches — a removal in flight must not find the app holding its own file — so the player bar re-arms its element from the unchanged source on the next play or seek (the rate hook re-applies its settings to the fresh element), and the video dialog simply closes and revalidates on reopen. Variant-only removals touch no media and release nothing: the meeting's playback must not die to delete a record. Failures are named toasts that keep the row, and a removal that rejects counts as a failed attempt like one that returns false.

## Risks / Trade-offs

- [Existing rows collapse unexpectedly] → the migration only groups exact source matches and keeps every record; the meeting shows all variants.
- [Variant metadata drifts from the file] → the index is the source of truth for the list and the selector; a missing file marks the variant unavailable instead of hiding it.
- [Comparison on long meetings is expensive] → alignment is linear over sorted segments and virtualized in the view.
- [Per-variant speaker names confuse] → the selector shows the active variant and the speaker panel works on it only; the meeting-level names stay a future question.
