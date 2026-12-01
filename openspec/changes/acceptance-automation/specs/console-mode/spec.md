# Spec Delta

## Purpose

The windowless face of the desktop application: the same commands the GUI calls, runnable from a console against a throwaway data directory, so the application's behaviour can be exercised end to end without a window and without the profile a person works in.

## ADDED Requirements

### Requirement: The console mode runs the application without windows

`vibe console` SHALL build the application with the GUI's command registry and managed state and SHALL NOT create a window, a tray icon, a shortcut, an autostart entry or a single-instance lock. It SHALL expose the commands over a JSON-RPC channel on standard input and output and SHALL forward every application event on that channel.

#### Scenario: A command through the channel

- **WHEN** the channel receives `get_models_folder` with no arguments
- **THEN** the answer is the path the GUI's command returns under the same data root, and no window is created

#### Scenario: An event reaches the caller

- **WHEN** a command emits `download_progress`
- **THEN** the event arrives on the channel with the payload the GUI receives

#### Scenario: A window-only command is refused by name

- **WHEN** the channel receives `pick_media_paths` or a tray command
- **THEN** the answer is a refusal naming the command as window-only, not an error about a missing window

### Requirement: The data root is mandatory and complete

In console mode every path the application resolves SHALL derive from `--data-root`: the config directory, the local-data directory, the temp folder and the default projects folder. The mode SHALL exit before touching the filesystem when the flag is missing, and no code path SHALL resolve a path outside the `paths` service.

#### Scenario: No data root

- **WHEN** `vibe console` starts without `--data-root`
- **THEN** it exits non-zero before creating a file and names the missing flag

#### Scenario: A run leaves the profile alone

- **WHEN** a scenario downloads a model, writes settings and saves a transcript under a data root
- **THEN** nothing is written under the user's configuration or local-data directories, and deleting the data root leaves no trace of the run

#### Scenario: A new direct path lookup

- **WHEN** a change adds a path lookup outside the `paths` service
- **THEN** the guard test fails and names the file

### Requirement: One registry for both faces

Every command SHALL be declared once, and that declaration SHALL produce both the GUI's handler table and the console dispatcher, with the same parameter names and the same error conversion.

#### Scenario: A command added for the GUI

- **WHEN** a command is added to the registry
- **THEN** it is callable through the channel without further edits, and the dispatch test calls it

#### Scenario: An argument as the frontend sends it

- **WHEN** the channel receives an argument in the camelCase form the frontend sends
- **THEN** the dispatcher binds it to the command's parameter as the GUI handler does

### Requirement: Scenarios run the application's own orchestration

The scenario runner SHALL execute the application's library functions against the console runtime through a substituted Tauri API and SHALL NOT re-implement application behaviour. Dialogs SHALL be answered from the scenario's script, file access SHALL be confined to the data root, and downloads SHALL be served by a local fixture server.

#### Scenario: A journey through the real code

- **WHEN** a scenario performs a first run through the functions the setup page calls
- **THEN** the data root holds the model files the fixture server served, and the channel carried the commands the GUI would have sent

#### Scenario: An unscripted dialog

- **WHEN** the application asks a question the scenario did not script
- **THEN** the scenario fails with the question's text instead of guessing an answer

#### Scenario: No network

- **WHEN** the suite runs with networking disabled
- **THEN** every scenario passes, because every download is served by the fixture server
