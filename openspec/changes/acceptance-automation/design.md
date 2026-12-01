# Design

## Context

An action in the GUI passes through three layers. Rust commands under `desktop/src-tauri/src/cmd`, registered in `main.rs`, own files, processes, devices and the server. TypeScript orchestration under `desktop/src/lib` and the page hooks owns the decisions the person sees: which file a selection names, what a first run downloads, what the request carries, how a transcript is stored and exported. The webview renders the result.

The first two layers are unit-tested apart from each other: Rust against fixtures, TypeScript against a mocked Tauri API. The browser mock in `desktop/src/mock-tauri` shows that the TypeScript layer runs against a substituted API surface. `cli.rs` already forwards arguments to the bundled server and hosts the application's own `clean-data` command. `tauri.conf.json` declares no windows: every window is created in `setup::setup`, so nothing in the framework forces a window to exist.

## Decisions

- **Three layers, three kinds of check.** Rust commands are checked by Rust tests and by console scenarios through the real runtime. Orchestration is checked by unit tests against a mocked API and by the same scenarios against the real one. The webview is checked by a person. No automated check is written against the third layer.
- **`vibe console` is the application without its face.** It builds the same `tauri::Builder` with the same command registry and managed state, skips the window, tray, shortcut, autostart and single-instance work of `setup::setup`, and leaves out the plugins only a window can use (`single_instance`, `global_shortcut`, `notification`, `autostart`, `window_state`, `updater`, `deep_link`). Commands that need a window by nature (`pick_media_paths`, `get_save_path`, the show and reveal commands, tray and indicator commands) answer a refusal that names them as window-only.
- **The data root is mandatory.** A `paths` service becomes the single place the application resolves its directories, replacing the direct runtime path calls (about 35 sites) and the relative store lookup. In the GUI it returns what those calls return today. In console mode every root derives from `--data-root`, and the process exits before touching the filesystem when the flag is missing. A guard test fails on a path lookup outside the service, so a new call site cannot bypass the isolation.
- **One registry, two expansions.** A declarative macro declares every command once with its parameters and expands into the GUI handler table and into the console dispatcher with the same argument names and the same error conversion. A test calls each entry through the dispatcher with sample arguments, so a command that exists for the GUI exists for the console on the same revision.
- **The bridge reuses the proven seam.** A Node entry builds the `lib/` modules with the Tauri API packages aliased to bridge implementations: `core` sends JSON-RPC to the runtime and delivers its event stream to `listen`; `plugin-fs` is the real filesystem under the data root; `plugin-store` is a JSON file there; `plugin-dialog` answers from a script the scenario supplies; `plugin-os` and `path` answer from the data root; opener, clipboard, process and http are recorded no-ops. The browser mock's handler shapes are reused where they were already honest.
- **Scenarios are the application's own code paths.** A scenario imports the functions a page calls (`ensureSelectedSupportModels`, `runComparison`, the transcripts store, the speaker stores, the exporters) and drives them through a journey, then asserts on the data root, the server's answers and the files. Logic that lives only inside a React hook and is needed by a scenario moves into `lib/` first, with its hook test kept.
- **Offline and fast.** Downloads in scenarios go to a local fixture server that serves small files with their declared sizes and hashes; no scenario depends on the network. The suite is its own `vitest` project, separate from the unit suite.
- **A person's checks are written down, not automated around.** The inventory below names, per area, what stays with a person. Those tasks stay open until the person reports the result. An agent never runs acceptance on a person's desktop host: console scenarios run on the Linux development host and on CI runners, a Windows runner included.

## Inventory: GUI action → where it is checked

| Area | Console scenario covers | Stays with a person |
|---|---|---|
| First run | whisper, Nemotron and TitaNet download in order; a cancel stops the chain; a disabled role is skipped; a failed transfer leaves the row's download state | the setup screen and its progress bar |
| Models | catalog per role; download with integrity; delete with confinement; selection by path and by id; the models-folder change; the quant switch; the diarization gate and migration | the rows, badges and chooser as they read |
| Transcription | a file with each option; the VAD requirement; chunk planning and resume; queue order; language reconciliation; corrupt-file recovery | audio quality, real long recordings |
| Comparison | the three residency answers; sequential runs with identical options; the diff of two transcripts | reading the result on screen |
| History and variants | save, list, delete; variant create, switch and delete with playback holds released | the list as it reads |
| Speakers | profiles, matching, merge, rename; excerpt spans and their durability; voice-memory thresholds | hearing an excerpt |
| Export | every format; auto-export on finish into the configured folder | opening the files in their readers |
| AI | local-only providers; a connection test against a fixture endpoint; summary and assistant requests carry no remote host | the quality of summaries and hints |
| Settings | every key round-trips through the store; migrations apply; an external edit is picked up | the page's layout and language |
| Clean data | `clean-data list` and `delete` on a fixture tree with a custom projects folder and a custom models folder | the installer's pages, the real uninstall |
| Deep link, single instance | a `vibe://download/?url=` target downloads from the fixture server; a second launch's arguments reach the running app | OS registration and prompts |
| Meeting detection | classification of process lists and window titles; the pause; the prompt state machine | real Zoom, Teams and Telegram calls |
| Meeting browser | allowlist matching; the blocked list; a policy change for an open session | a real call in the embedded browser |
| Recording and devices | device selection logic; recording limits; file naming; the multi-device mix on fixture inputs | real microphones, loopback, screen capture |
| Updater | channel manifests from fixtures; a tampered manifest is refused | live releases |
| Phone handoff | pair, status and revoke against a fixture peer | a real phone |

## Risks / Trade-offs

- [Windowless Tauri may not start on every platform] → the spike in task 3.1 proves the runtime on the Linux host and in a Windows CI runner before any scenario is written; a platform that cannot run windowless keeps its mock-level checks and the limitation is recorded.
- \[The dispatcher drifts from `generate_handler!`\] → one macro declares both, and the dispatch test calls every entry.
- [Path isolation leaks through a new call site] → the guard test reads the source and names the file.
- [Scenarios ossify hook internals] → they import `lib/` functions only; moving logic out of a hook belongs to the task that needs it.
- [The suite grows slower than the unit suite] → its own project, an in-process fixture server, no network.
