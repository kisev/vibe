# Design

## Context

See `proposal.md` for the motivation. The constraints that shape this design:

- The app's data lives in three roots the runtime resolves: the config
  directory (settings store, `speaker-profiles.json`, diagnostics logs),
  the local-data directory (default models folder, the server cache, the
  yt-dlp fallback) and the OS temp folder (speaker excerpts). The roots
  follow the app identifier, not a fixed path list.
- The meetings and transcripts live in the configured projects folder —
  `Documents/Vibe` by default, but a user-chosen location is supported —
  and the settings store is the only place that records a custom
  location.
- The Windows installer is NSIS and already carries the fork's hook file
  (`nsis-hooks.nsh`); Tauri's NSIS template supports custom pages through
  the hook mechanism. Linux packages are deb and rpm with maintainer
  scripts. macOS installs from a disk image with no installer pages.
- A user-configured models folder can point anywhere, including outside
  every app-owned root.

## Goals / Non-Goals

**Goals:**

- One opt-in checkbox at install and uninstall that makes the app's own
  data disappear.
- The projects folder survives by construction, not by careful aiming.
- The deletion list follows the directories the app actually uses.

**Non-Goals:**

- Any in-app reset (a settings "start fresh" button is a separate feature).
- Deleting user-placed model files in a custom models folder.
- A macOS installer (the disk-image distribution stays as is).
- Migration or export of the data that is deleted.

## Decisions

- **The exclusion is resolved before anything is deleted.** The cleanup
  first reads the settings store for `projects_path` (and the models
  folder), builds the deletion list minus those exclusions, and only then
  removes. Reading precedes deleting in one helper, so the settings can
  be part of the deletion without ever endangering what they point at.
- **The deletion list is enumerated by the same code on every platform.**
  A small helper resolves the three app-owned roots and the two
  exclusions from the live settings; the NSIS pages, the deb/rpm scripts
  and the docs all call or mirror that enumeration. On Windows the
  uninstaller runs the helper through the installed app binary's
  clean-up command; the scripts never carry a second, drifting copy of
  the paths.
- **Opt-in, off by default, both directions.** The checkbox defaults to
  unchecked: an uninstall that silently eats settings is the classic
  support incident. The installer shows the option only when previous
  data exists.
- **The page names what it deletes and what it keeps.** The categories
  (settings, voice profiles, logs, default models, server cache, yt-dlp,
  temp) and the two kept things (meetings and transcripts; a custom
  models folder) appear in the page text, so the decision is informed.
- **Windows uninstall order: program files, then data.** The data step
  runs after the program removal succeeded, so a failed program removal
  never leaves a half-cleaned machine.
- **Linux: purge semantics only.** `dpkg remove` keeps data, `dpkg purge`
  deletes the app-owned roots with the same exclusion rule; the rpm
  script mirrors it. Anything stronger (prompting mid-remove) is not
  worth the maintainer-script complexity.
- **macOS documents the same rule.** A docs page lists the three
  app-owned folders to delete by hand and says the projects folder must
  stay — the same enumeration, written once.

## Risks / Trade-offs

- [The helper must exist on the machine at uninstall time] → the
  uninstaller invokes the installed binary's clean-up command before the
  program files go; if the binary is already gone, the page falls back to
  the enumerated default roots with the default projects folder excluded,
  and says which custom locations it could not resolve.
- [NSIS custom pages drift from Tauri template updates] → the pages live
  in the fork's hook file, the template stays stock, and the packaging
  workflow compiles the installer in CI so drift fails the build.
- [A user relocates the projects folder into an app-owned root] → the
  exclusion is by resolved path, so a projects folder nested under the
  config directory is still excluded by prefix; the helper tests cover
  the nested case.
- [Deleting models the user still wants] → only the default models
  location is ever deleted; a custom folder is named as kept on the page.

## Migration Plan

1. Add the enumeration helper with its exclusion logic and tests.
1. Add the NSIS uninstaller page and installer option through the hook
   file; verify the built installer end to end on Windows.
1. Add the deb/rpm purge scripts and the macOS docs page.
1. Rollback is the previous installer; the running app never depends on
   any of this.

## Open Questions

None. The checkbox is opt-in and off by default on both pages.
