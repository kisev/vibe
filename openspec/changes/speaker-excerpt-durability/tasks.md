# Tasks

## 1. Durable excerpt playback

- [ ] 1.1 Compute each speaker's excerpt span from the transcript segments (longest contiguous run of that speaker, clipped to 10–15 s) in a pure helper; verify unit tests cover single-speaker runs, merged adjacent segments, the clip window and a speaker with no usable span
- [ ] 1.2 Extend the panel's excerpt player to range playback: play `[start, end]` of a source, stop at the end bound, keep the one-at-a-time and stop-early behavior; verify component tests with an injected fake audio element
- [ ] 1.3 Point the panel's play button at the meeting's media copy resolved from the record, with the server-written temp WAV only as the in-session fallback for a job that just finished; verify a hydrated record plays without touching the temp folder
- [ ] 1.4 Verify old records whose `speakerExcerpts` point at pruned temp paths still play through the media copy, and that `useMissingExcerpts` no longer gates the button for them

## 2. The media copy is mandatory when speakers ran

- [ ] 2.1 Make the meeting save require the media copy when the record carries diarized segments or `speakerMemory`; verify a save whose copy fails returns a named error instead of storing an external or temp path
- [ ] 2.2 Surface that save failure to the user at save time; verify the queue shows the failed save and the transcript stays in the session instead of silently persisting an unplayable record
- [ ] 2.3 Verify non-diarized saves keep today's best-effort copy behavior

## 3. Confirmation lifecycle

- [ ] 3.1 Add the fully-confirmed predicate (every diarized row is `accepted` or has a user-typed name, none `undetermined` or `rejected`); verify unit tests over the state matrix
- [ ] 3.2 Render the confirmed list read-only with rename fields active and no pending actions; verify component tests for the confirmed, mixed and empty states
- [ ] 3.3 Keep the panel available while the list is not fully confirmed, on hydrated and just-finished transcripts alike; verify a reopened unconfirmed meeting shows every row's actions

## 4. Reset and local re-match

- [ ] 4.1 Implement the reset action: feed the record's `speakerEmbeddings` through the existing matching and calibration path against the current profiles, restore proposal states, and keep names editable; verify unit tests with renamed, merged and deleted profiles
- [ ] 4.2 Handle records without embeddings: state that the determination cannot re-run and keep the stored names; verify the panel test
- [ ] 4.3 Verify the reset completes without the server, without decoding audio, and without changing the profiles themselves

## 5. Verification and polish

- [ ] 5.1 Add the user-facing strings for the confirmed state, the reset action and the cannot-re-run case in every locale; verify the i18n audit
- [ ] 5.2 Run the desktop test suite and `task verify`; verify the speaker panel and store suites are green
- [ ] 5.3 Verify by hand: transcribe with diarization, restart the app twice, reopen the meeting, play every speaker's excerpt, confirm the list, reset it, rename a speaker; verify every step works after each restart

## Workflow follow-up

- Archive the change after review requirements are satisfied.
- Verify the archived specs match the implemented behavior.
