# Work with meeting variants

A **meeting** is one recording or one media file: it owns one row in the recents list, one date, and one place to work. The list groups meetings under a `yyyy-MM-dd` heading for the day they were captured, newest day first. A **variant** is one transcription of that meeting's audio. Transcribing the same audio again — with another model, another language, or different options — adds a variant instead of another row.

## Re-run a meeting

1. Open the meeting from the recents list.
1. Choose **Transcribe again** in the variant bar above the transcript.
1. Pick the model, language, and options for this run.
1. Run it. When it finishes, the new transcription is appended as a variant; the meeting row and the earlier variants stay as they were.

Re-transcribing from the row menu (the three-dot menu in the recents list) appends a variant the same way.

## Switch variants

The variant bar lists every transcription with its model, language, and date, and marks the active one. Selecting another variant changes the transcript view and everything exported from it. The newest variant is active by default when a meeting is opened.

A variant whose record file disappeared from disk stays in the list marked **File missing**; select another one rather than opening a blank transcript.

## Compare two variants

1. Open a meeting with at least two variants.
1. Choose **Compare** in the variant bar.
1. Pick a variant on each side.

The two transcripts are aligned by time. Rows whose text differs are marked, and a line that exists on only one side is shown with the other side empty. The comparison is read-only: neither record is changed and nothing is merged.

## Speakers per variant

Speaker names, match memory, and voice excerpts belong to one variant, and the speakers panel works on the active variant. Typing a name there renames that variant only. Remembering a voice updates the shared voice profile, so a later variant can match the same person — but it keeps its own names until you name or confirm them there.

## What deletion removes

The row menu (the three-dot menu of a meeting) offers the two deletions separately, and each confirmation names exactly what goes:

- **Delete transcription** removes the meeting's active variant record and the temporary speaker excerpts it referenced. The meeting row, its other transcriptions, the shared audio, the device tracks and the video stay. Deleting the last transcription keeps the recording too: the meeting stays in the list and opens ready to be transcribed again. The item is disabled when the meeting has no transcriptions left.
- **Delete meeting** removes the meeting's project folder and everything in it: every transcription, the meeting's copy of the audio, the device tracks, and the video. For a recording without transcriptions the confirmation is titled "Delete recording" and removes the same folder.

The delete button in the variant bar does the first of these — it removes the variant it is on, with its own confirmation and the same behavior. Deleting all projects in Settings (Settings → Transcription → Projects folder → **Delete all projects**) removes every meeting the way **Delete meeting** does, and reports how many could not be removed.

Deleting right after listening works: the app stops its own playback first — the player bar's audio element and any speaker excerpt playing from that meeting — and tries the removal a second time after a short wait, so its own open files cannot block the delete. When a removal still fails, usually because another program holds a file of the meeting open, a visible error names the failure, nothing is removed, the row stays in the list, and you can retry the same action. Deleting the meeting that is currently open in the session closes its view; the session returns to the empty start screen with nothing left to play.

The speaker voice profiles are shared and are not part of a meeting, so deleting a meeting never removes a profile.

## Storage

A meeting is a project folder under the documents `Vibe` folder: `meeting.json` is the index, `transcripts/<variant-id>.vibe.json` holds each record, and one `audio.<ext>` copy is shared by all variants. Older installs stored one `transcript.vibe.json` per folder, or a flat `.vibe.json` file, and are migrated into this layout the first time the app lists them. No transcript record is deleted by the migration. Transcripts of the same source and capture date are grouped into one meeting.
