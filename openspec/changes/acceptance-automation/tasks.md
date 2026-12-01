# Tasks

## 0. Scope reset

- [x] 0.1 Remove the GUI harnesses from this change (the first run on the installed app, the installer pages) and the rule that allowed them; record in the proposal, the design and the spec that acceptance by hand stays with a person and that no agent runs acceptance on a person's desktop host — 2026-12-01.
- [x] 0.2 Drop the browser-driven acceptance specs written under this change and their mock additions; restore `speaker-excerpt-durability` 5.3 to an open by-hand task — 2026-12-01.
- [x] 0.3 Keep the server-contract script and its Taskfile target — 2026-11-29: `scripts/check_server_contract.py` passed on a Windows build (1.2.0 at `3fadbffe`) and on a Linux build, printing the three residency answers and 4 speakers for Nemotron-3 and Sortformer v2.1; a missing input or a wrong model exits non-zero.

## 1. Inventory

- [ ] 1.1 Write the inventory of GUI actions by area (first run, models, transcription, comparison, history and variants, speakers, export, AI, settings, clean data, deep link, meeting detection, meeting browser, recording, updater, phone handoff): for each, the library function or command that performs it and whether a console scenario covers it or it stays with a person; land it in `design.md`

## 2. Data root isolation

- [ ] 2.1 Add a `paths` service to the desktop crate that resolves the config, local-data, temp and default projects directories, backed by the runtime in the GUI and by `--data-root` when it is set; replace every direct path lookup and the relative store lookup with it; verify the GUI resolves the same paths as before on each platform
- [ ] 2.2 Make the data root mandatory outside the GUI: the console mode exits before touching the filesystem when it is missing and names the flag; verify with a test that no file is created
- [ ] 2.3 Add the guard test that fails on a path lookup outside the service; verify it fails when a direct lookup is reintroduced

## 3. Console runtime

- [ ] 3.1 Spike before any core work: build the application without the window, tray, shortcut, autostart and single-instance work of `setup::setup` and without the window-only plugins; start it on the Linux host with a data root; call `get_models_folder`, `get_model_metadata` and `download_model` over a stdio JSON-RPC channel and receive `download_progress`; record the Windows result from a CI runner, never from a person's desktop
- [ ] 3.2 Introduce the command registry that expands into the GUI handler table and the console dispatcher with the same parameter names and error conversion; migrate every command to it; verify the GUI still handles every command
- [ ] 3.3 Add the dispatch test that calls each registry entry through the console dispatcher with sample arguments, camelCase included; verify it names a command missing from either expansion
- [ ] 3.4 Forward every application event on the channel and shut the runtime down cleanly at end of input; verify an in-flight download is cancelled and its partial file handled as the GUI does
- [ ] 3.5 Answer window-only commands with a named refusal; verify `pick_media_paths`, `get_save_path`, the tray and the indicator commands

## 4. Bridge

- [ ] 4.1 Build the Node bridge entry that aliases the Tauri API packages for the `lib/` modules, sends commands over the channel and delivers events to `listen`; verify with a script that lists the catalog and resolves a model path
- [ ] 4.2 Implement the plugins on the data root — the real filesystem, a JSON store, scripted dialogs that fail on an unscripted question, os and path answers, recorded no-ops for opener, clipboard, process and http; verify each with a unit test
- [ ] 4.3 Add the in-process fixture server that serves model files with declared sizes and hashes; verify a download scenario passes with networking disabled

## 5. Scenarios

- [ ] 5.1 First run: the default set downloads in order through the setup page's own functions; a cancel stops the chain; a disabled role is skipped; a failed transfer leaves the row's download state
- [ ] 5.2 Models: the catalog per role; a download with integrity; a delete with confinement; selection by path and by id; the models-folder change; the diarization gate and migration for the default and a switched entry
- [ ] 5.3 Transcription: a file with each option against the real server; the VAD requirement; chunk planning and resume; queue order; language reconciliation; corrupt-file recovery
- [ ] 5.4 Comparison: the three residency answers; sequential runs with identical options; the diff of two transcripts
- [ ] 5.5 History and variants: save, list and delete a meeting; create, switch and delete variants with playback holds released
- [ ] 5.6 Speakers: profiles, matching, merge, rename; excerpt spans and their durability; voice-memory thresholds
- [ ] 5.7 Export: every format, and auto-export on finish into the configured folder
- [ ] 5.8 AI: local-only providers; a connection test against a fixture endpoint; summary and assistant requests carry no remote host
- [ ] 5.9 Settings: every key round-trips through the store; migrations apply; an external edit is picked up
- [ ] 5.10 Clean data: `clean-data list` and `delete` on a fixture tree with a custom projects folder and a custom models folder
- [ ] 5.11 Deep link: a `vibe://download/?url=` target downloads from the fixture server
- [ ] 5.12 Meeting detection and browser policy: classification of process lists and titles; the pause and the prompt state machine; allowlist matching and the blocked list
- [ ] 5.13 Move hook-only logic a scenario needs into `lib/`, keeping each hook test green; verify no scenario imports a React module

## 6. Wiring, CI and evidence

- [ ] 6.1 Add `accept:console` to the Taskfile (build the console binary, run the scenario project) and make the `accept:server-contract` description host-neutral; verify both from a clean checkout on the Linux host
- [ ] 6.2 Run the console acceptance in CI on Linux, macOS and Windows runners; verify the job is green on a pull request
- [ ] 6.3 Document the mode: how to run a scenario, how to write one, what a person still checks; verify the docs pages pass their checks
- [ ] 6.4 Record in the changes whose manual items the scenarios cover which items now have automated evidence and which stay with a person; verify no by-hand task is marked done by this step

## 7. Close

- [ ] 7.1 Run `task verify`, the console acceptance and the server contract; fix every finding; verify with the `openspec verify` skill, then archive
