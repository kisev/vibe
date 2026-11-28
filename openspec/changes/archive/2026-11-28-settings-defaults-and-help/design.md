# Design — settings-defaults-and-help

## Context

The settings screen is the app's contract with the user: every switch decides something the
user cannot see from the label alone. When the defaults are wrong, the notes contradict the
controls, and parameters carry no explanation, the contract is broken before a recording
starts.

## Decisions

- **Quality-relevant defaults are on.** Loudness normalization and speaker separation change
  whether a recording is usable, and the app's own note says normalization improves accuracy —
  a default that contradicts the app's own advice is a bug in the defaults. "Reset audio
  processing" restores the defaults, so it restores them on.
- **The Whisper-only note belongs to the Whisper options, not the speaker toggle.** The
  Whisper-specific decoding options are what disappear for other engines; speaker separation
  runs on its own model for every engine. Sitting under the speaker toggle, the note read as
  "speaker recognition is Whisper-only" — the opposite of the truth.
- **No upstream community link ships.** The fork's maintainer does not run the upstream
  Discord server; a link to it is a pointer at a community that cannot answer for this build.
  The help grid carries the fork's own links, and the settings test scans the whole tree for
  the removed entry.
- **A hint explains in one line; the info icon carries the rest.** One description doubled as
  the visible text and the tooltip, so the tooltip repeated the visible line and a long
  explanation clamped into unreadable truncation. The row now renders a short visible hint
  under the label and the longer explanation behind an info icon: the label names the
  control, the hint names the consequence, the explanation carries the detail. Rows that have
  nothing beyond the hint render no icon at all — an icon that repeats the visible text is
  noise. Action rows cannot host a tooltip trigger inside their own button, so their
  explanation renders visibly below the hint; nothing there is hover-only.
- **A wrong default is repaired, not persisted.** The migration only revalidates a preference
  the user actually has; a fresh install starts from the defaults, and a user who turned
  something off keeps it off.

## Risks / Trade-offs

- [The hint/explanation split doubles the catalog surface] → every key exists in all 22
  catalogs with exact parity, enforced by the i18n audit wired into `task verify`.
- [A short hint hides a caveat] → the caveat lives in the explanation one icon away, and the
  copy rule is that the hint names a consequence, never a restatement of the label.
