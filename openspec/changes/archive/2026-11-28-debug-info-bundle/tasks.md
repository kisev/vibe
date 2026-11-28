# Tasks

> Verification (2026-11-28): the archive contents and the explicit exclusions task 1 promised were
> not actually written in `design.md`; added them, together with the unlisted-secret presence
> rule the allowlist code implements. `docs/how-to/troubleshoot-a-crash.md` claimed the archive
> never carries media paths (the log still can) and that every unlisted setting is dropped (a
> secret-looking key is kept as presence); both sentences now match the spec and the code.
> No code change was needed.

- [x] 1. Decide and document what the archive holds and what it redacts, in the change's design: log file, settings with secrets replaced by their presence, versions, platform, catalog digest; explicitly no media, no transcripts, no paths outside the app's own folders.
- [x] 2. Add a command that assembles the archive into the app's config folder and returns its path; redact keys by name against an allowlist of config keys, so a new secret cannot leak by default.
- [x] 3. Offer the action in the diagnostics surface next to the pre-filled issue link, with the content list shown before it runs and the finished file revealed afterwards.
- [x] 4. Test the redaction: a settings file carrying an API key, a pairing token and a normal preference yields the preference and only the presence of the secrets.
- [x] 5. Docs: how to report a problem, what the archive contains, and that nothing is sent automatically.
- [x] 6. Acceptance: one bundle opened by hand contains what it promised and nothing else.
- [x] 7. Trim the pre-filled issue: errors and warnings, app lifecycle lines and the log tail, with routine progress dropped and a size cap.
- [x] 8. Scrub identifiers in the issue body: media paths collapse to file names, home-directory prefixes disappear, device names and transcript titles become placeholders.
- [x] 9. Show the exact issue body before the browser opens; verify with a failed-transcription report that the body is trimmed, scrubbed and unchanged from the preview.
