# Proposal

## Why

Reinstalling or upgrading over an old installation carries years of
accumulated app data: stale settings, models from retired formats, caches
from old engines, logs. Today the only way to start clean is to find and
delete those folders by hand, and the one folder that must never be lost —
the saved meetings and transcripts — sits near enough to the rest that a
manual cleanup risks taking it out too. The installer and uninstaller are
the right place to offer this: one checkbox, done once, with the
transcripts catalog named as untouchable.

## What Changes

- The Windows uninstaller gains a clean-uninstall page: a checkbox that
  deletes the app's data after the program files are removed — settings,
  voice profiles, logs, the default models folder, the server cache, the
  yt-dlp fallback and the app temp — with the categories listed in the
  page and the saved transcripts and meetings named as kept.
- The Windows installer gains the matching clean-install option when it
  finds data from a previous installation: the same deletion before the
  new version's first run.
- The saved transcripts and meetings catalog is never touched under any
  circumstance: the cleanup resolves the configured projects folder
  before deleting anything and excludes it explicitly, whether it is the
  default `Documents/Vibe` or a user-chosen location.
- A models folder the user pointed somewhere else is user data, not app
  data: it is never deleted, and the page says so.
- Linux packages remove the app's data on purge (`apt purge`, the rpm
  equivalent), never on a plain remove; macOS has no installer pages, so
  its manual path is documented instead.

## Capabilities

### New Capabilities

- `clean-install`: what a clean install and a clean uninstall remove,
  what they must never remove, and how the option is offered on each
  platform.

### Modified Capabilities

## Impact

- `desktop/src-tauri/nsis-hooks.nsh` (installer and uninstaller pages),
  the NSIS template wiring in `tauri.conf.json`, and the deb/rpm
  maintainer scripts.
- A small helper that enumerates the app's data roots (config, local
  data, temp) and resolves the configured projects folder to exclude, so
  the deletion list follows the app's real directories instead of a
  hardcoded copy.
- Documentation of the macOS manual path and the Linux purge semantics.
- No change to what the running app stores or reads.
