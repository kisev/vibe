# Proposal

## Why

The speaker-determination panel is the one place a user decides who said
what, and it is the one place the app goes silent after a restart. The
server writes each speaker's excerpt into the app's temp folder, the
record stores those temp paths, and the panel disables playback the
moment the temp folder is pruned — so the exact workflow the panel exists
for (come back later, listen, name the speakers) is the one it cannot
serve. Restarting mid-queue, rebooting the machine, or simply coming back
tomorrow all land on a dead play button.

## What Changes

- Excerpt playback reads the speaker's own span from the meeting's
  durable media copy, keyed by segment timestamps, instead of temp WAV
  files. The server's excerpt WAVs stay as an in-session fast path, and a
  saved record never depends on them.
- A diarized meeting always carries a playable media copy: saving makes
  the copy mandatory when diarization or voice memory ran, not
  best-effort.
- The speaker determination survives any number of restarts and stays
  available while the list is not fully confirmed: every row keeps its
  play button, its confidence, and its accept/reject/rename actions on a
  hydrated transcript.
- Once every speaker is confirmed, the panel shows the list as confirmed
  and gains a reset action: re-running the determination re-matches the
  stored embeddings against the profiles locally — no re-transcription,
  no server round-trip — and names stay editable afterwards.
- Records stop persisting temp excerpt paths; existing records that carry
  them resolve playback through the media copy transparently.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `speaker-voice-memory`: excerpt playback is durable (media-copy based,
  restart-proof) instead of temp-file based; the panel's availability
  follows the confirmation lifecycle (unconfirmed — always available,
  confirmed — reset and rename); the record stops depending on the temp
  folder.

## Impact

- `desktop/src/pages/main/components/speakers-panel.tsx` (playback source,
  confirmed state, reset action), `desktop/src/lib/speaker-memory.ts`
  (re-match from stored embeddings), `desktop/src/lib/transcripts-store.ts`
  (mandatory media copy for diarized saves, excerpt-path migration).
- The excerpt player moves from one-shot file playback to range playback
  over the meeting's media copy.
- The server-side excerpt writing stays; only the desktop stops depending
  on it after a save.
- No new models, no protocol changes, no migration beyond reading old
  records without their dead temp paths.
