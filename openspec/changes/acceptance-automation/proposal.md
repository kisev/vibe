# Proposal

## Why

Two things this session made plain.

First, the unarchived changes carry 22 acceptance items that only a person can close today, and most of them re-check behaviour a machine could exercise: which files a fresh install downloads, what a request carries for a given selection, what a clean install deletes, what a comparison reports.

Second, the first attempt to automate them was wrong. Harnesses that launch the real application on the maintainer's own Windows profile touched the profile they work in, and one run was interrupted by hand. That approach is rejected for good: no automated check may open a window on a person's desktop or read and write the profile they use.

The application already has the seam this needs. Every action the GUI performs passes through two layers below the webview: Rust commands registered in `generate_handler!`, and TypeScript orchestration under `desktop/src/lib` that calls them through the Tauri API. The browser mock in `desktop/src/mock-tauri` substitutes that API surface at build time, which proves the seam is real. What is missing is a way to run the two layers together, against a real server and a throwaway data directory, with no window at all.

## What Changes

- A `console` mode in the vibe binary: the same application built without windows, tray, shortcuts, autostart or a single-instance lock, exposing the app's own commands over a JSON-RPC channel on standard input and output and forwarding the events the GUI would receive.
- A mandatory `--data-root`: in console mode every path the application resolves — config, local data, temp, the default projects folder — lives under that directory, and the mode refuses to start without one. A console run can never touch the profile the GUI uses.
- One command registry: a single declaration that expands into both the GUI's handler table and the console dispatch, so a command cannot exist for one face and be missing from the other.
- A Node bridge that runs the app's own `lib/` orchestration against the console runtime, substituting the Tauri API packages the way the browser mock does, but with real files under the data root, scripted dialog answers and recorded no-ops for clipboard, opener and process.
- A console scenario suite: the GUI's user journeys expressed through the same library functions the pages call — first run, models, transcription, comparison, history and variants, speakers, export, AI, settings, clean data, deep links, meeting detection and browser policy — run against a local fixture server, offline and in seconds.
- The server-contract script and its Taskfile target, already in the tree.
- A recorded rule for what stays with a person: seeing, hearing, real devices, OS prompts, the installer. Those checks are listed per capability, stay open until the person reports, and are never marked done by an automated run.

## Capabilities

- `console-mode` (new): the windowless runtime, its data-root isolation and its channel contract.
- `dev-tooling` (modified): console acceptance under the task facade, the ban on automated GUI acceptance, and the record of by-hand acceptance.

## Impact

`desktop/src-tauri` (a `paths` service replacing direct path lookups, a headless setup path, the command registry macro, the console runtime), `desktop/src/lib` (hook-only logic moved out where a scenario needs it), a new console bridge and scenario project under `desktop`, the Taskfile, one CI job per platform, and the acceptance notes of the changes whose manual items the scenarios cover.

## Non-Goals

- Any automated GUI acceptance: no harness launches the application's windows, no browser-driven spec is written for acceptance, and no agent runs acceptance on a person's Windows host.
- Checking what only a person can judge: layout, audible playback, real microphone and loopback devices, OS permission prompts, the installer's pages, updater flows against live releases.
- A second implementation of application behaviour: scenarios call the application's own functions, and nothing is re-expressed in Rust or in a test-only copy.
