# Design

## Context

The diagnostics surface already opens a pre-filled GitHub issue. It embeds the whole log and a block of app information in the issue URL, so a report carries every line the app wrote — including media paths, device names and whatever a future feature logs. There is no telemetry by design; the report is the only evidence channel, which makes both halves matter: enough to debug, nothing to regret posting.

## Decisions

- **Redaction is allowlist-shaped.** The settings block is built from a fixed list of keys; a secret or a new personal field is absent by default rather than filtered by name, and an unlisted key that nevertheless names itself a secret is kept only as its presence (`<set>`), never its value. The same rule applies to the issue text.
- **The archive holds exactly four files.** `info.txt` (app and server versions, commit, platform, catalog digest), `settings.json` (the allowlisted preferences), `log.txt` (the current log) and `README.txt` (what the archive is). It holds no audio, video or transcript file and no transcript text; the only media paths it can carry are the ones the log already recorded, and the settings block reduces the model path to its file name.
- **The issue carries significant evidence, not the whole log.** Lines at error and warning level, the app's own lifecycle lines (start, server spawn, model load, transcription start/finish) and the tail of the log are kept; routine progress lines are dropped. The result is capped by size.
- **Identifiers are scrubbed.** Media paths collapse to their file name, home-directory prefixes disappear, device names and transcript titles are replaced by placeholders, and the settings block never holds file-system paths outside the app's own folders.
- **The archive and the issue text differ.** The archive is the full record for a maintainer who asks; the issue is the safe default. Both are listed before the person shares anything, and neither is sent automatically.
- **A preview is the consent gate.** The person sees exactly what the issue body will contain before the browser opens, and can still attach the archive themselves.

## Risks / Trade-offs

- [Trimming removes the line that explains a bug] → keep the tail whole for the last minutes, and let the person attach the full archive when asked.
- [Redaction breaks a path a maintainer needs] → the archive keeps canonical app paths; only personal media paths are collapsed.
- [A new log field leaks] → the allowlist means a new field is omitted until someone adds it deliberately.
