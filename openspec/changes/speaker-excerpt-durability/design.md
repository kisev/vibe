# Design

## Context

See `proposal.md` for the motivation. The constraints that shape this design:

- The server writes per-speaker excerpt WAVs into a per-recording folder
  under the app temp directory (`cmd/transcribe.rs`), the record persists
  those paths (`speakerExcerpts`), and `useMissingExcerpts` disables the
  play button when they are gone — which is the documented behavior after
  a temp prune or a restart.
- The record already persists the durable state the panel needs:
  `speakerMemory` (confidence, state, profile link), `speakerNames`,
  and `speakerEmbeddings` per speaker. Only the audio source is
  session-scoped.
- Every meeting project folder is designed to hold a durable media copy
  (`audio.<ext>`) next to the record; the copy is best-effort today, and
  an imported source whose copy fails leaves the record pointing at an
  external path.
- The excerpt player already accepts any source and enforces
  one-at-a-time playback; `speaker-matching.ts` already scores embeddings
  against profiles with calibrated bands.

## Goals / Non-Goals

**Goals:**

- Playback and determination that survive restarts by construction, not
  by preserving temp files.
- A confirmation lifecycle the user can always come back to: available
  until fully confirmed, resettable afterwards.
- Re-running the determination stays local and instant.

**Non-Goals:**

- Changing what the server writes or the embedding model itself.
- Re-transcribing to re-run the determination.
- Persisting excerpt WAVs into project folders (the media copy already
  exists; a second per-speaker file is redundant weight).

## Decisions

- **Play ranges of the media copy, not excerpt files.** The panel
  computes each speaker's excerpt span from the transcript's own segments
  — the longest contiguous run of that speaker's speech, clipped to the
  10–15 s target — and plays `[start, end]` of the project's media copy.
  The span is deterministic, needs nothing from the server, and survives
  everything the media copy survives. The server's excerpt WAVs stay as
  the in-session fast path while a job just finished; a hydrated record
  never touches them.
- **The media copy becomes mandatory when speakers ran.** Saving a
  meeting that has `speakerMemory` or diarized segments fails loudly when
  the copy cannot be written, instead of silently storing a path that
  dies with the temp folder or the moved source. Non-diarized saves keep
  today's best-effort behavior.
- **Records stop depending on `speakerExcerpts`.** The field stays
  readable for old records but is no longer the playback source; new
  saves may keep writing it for the in-session path, and nothing reads it
  after a hydrate.
- **Confirmed means every row carries a user decision.** A row is decided
  when its state is `accepted` or `overridden` (a user-typed name), and
  not `undetermined` or `rejected`. The panel is fully confirmed when
  every diarized speaker row is decided; it then renders read-only rows,
  keeps rename fields active, and shows one reset action.
- **Reset re-runs the match from stored embeddings.** `speakerEmbeddings`
  are already in the record; reset feeds them through the existing
  matching and calibration path against the current profiles, then
  restores proposal states. No audio decoding, no server call, no
  re-transcription — so it is safe to offer permanently.
- **Old records migrate by interpretation, not rewriting.** A record with
  dead temp paths simply resolves playback through the media copy and the
  computed span; no on-disk migration pass.

## Risks / Trade-offs

- [Range playback needs seekable media] → every copy the app writes is a
  plain media file the webview audio element can seek; the span is
  clamped to the file duration, and a speaker with no usable span keeps
  today's "no usable excerpt" row.
- [The computed span may differ from the server's excerpt choice] → the
  span only has to be that speaker's own audible speech; determinism and
  availability matter more than matching the server's pick.
- [Mandatory copies fail saves that previously succeeded] → the failure
  surfaces at save time with a named reason, which is strictly better
  than a transcript whose speaker panel silently dies on reopen.
- [Embedding-less old records cannot re-run] → those rows keep their
  stored names and the reset action states that the determination cannot
  re-run for them.

## Migration Plan

1. Land span computation and range playback; the panel switches its
   source to the media copy (in-session fallback to the server WAVs).
1. Make the media copy mandatory for diarized saves.
1. Add the confirmed state, the reset action and the local re-match.
1. Old records need nothing: playback resolves through the media copy on
   first open.

Rollback is the previous release; no on-disk format changes exist.
