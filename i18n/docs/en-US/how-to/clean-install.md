# Clean install or clean uninstall

A clean start deletes Vibe's own data — stale settings, models from retired formats, caches, logs — without touching the one thing that must never be lost: the saved meetings and transcripts. The same cleanup is offered at uninstall, at install over an old version, and by hand on Linux and macOS.

## What is deleted, and what is kept

A clean install or clean uninstall deletes the app's data in three places it owns:

| Data | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Settings store, voice profiles, logs | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Default models folder, server cache, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(same folder as above)* |
| Temp files | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | the temp folder's `vibe_temp_*`, `vibe*-updater*` |

On macOS the two data roots coincide in one folder, so the cleanup deletes it once.

Kept, always:

- **Your meetings and transcripts** — the projects folder, `Documents/Vibe` by default or wherever you moved it. The cleanup resolves its location from the settings before deleting anything, so a relocated catalog survives too.
- **A models folder you pointed somewhere else.** Only the default location above is app data; a custom models folder is your data.

The enumeration is the app's own: the installer and uninstaller call the installed binary's `clean-data` command, which reads the settings for the projects folder and the models folder before anything is deleted. If the settings file exists but cannot be read, the command refuses to delete rather than guess.

## Windows

The uninstaller ends with a **Clean uninstall** page: a checkbox (unchecked by default) that deletes the data above once the program files are removed. Leave it unchecked and only the program files go.

The installer shows the matching **Clean install** page only when it finds data from a previous installation — a first install never sees it. Checking it applies the same deletion before the new version's first run, so the fresh install starts with fresh defaults.

Both pages run the cleanup through the installed binary, so custom folders are protected by the same rules. The command can also be run by hand from a terminal:

```console
vibe clean-data list
vibe clean-data delete
```

`list` prints the deletion list and the exclusions; `delete` runs it.

## Linux

Removing the package keeps the data; purging deletes it:

```console
sudo apt remove vibe    # data stays
sudo apt purge vibe     # the data above is deleted, projects folder kept
```

On rpm distributions a plain removal keeps the data as well; the purge equivalent is the explicit opt-in:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

The maintainer scripts mirror the same enumeration: they read each user's settings for the projects folder and a custom models folder before deleting, so a relocated catalog survives there too. XDG relocations of the config or data roots are not resolved by the scripts — such folders are kept, never wrongly deleted.

## macOS

The disk image has no installer pages, so the cleanup is manual. If you moved the projects folder, look up its location first — it is recorded in the settings file this cleanup is about to delete:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Then delete the app's data:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

The projects folder (`~/Documents/Vibe` unless you moved it) is not inside either path, so it stays. A custom models folder is not touched either — [import a custom model](/vibe/docs#use-a-custom-model) covers where those live.

## Related pages

- [Settings and config](/vibe/docs#settings) for the config file and its location.
- [Switch update channels](/vibe/docs#switch-update-channels) for moving between Release, Beta and Dev.
- [Install Vibe](/vibe/docs#install) for the first install this page cleans up after.
