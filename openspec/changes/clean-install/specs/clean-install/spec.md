# Spec Delta

## Purpose

Defines what a clean install and a clean uninstall remove, what they must never remove, and how the option is offered on each platform — so a fresh start never costs the user their saved meetings and transcripts.

## ADDED Requirements

### Requirement: The uninstaller offers a clean uninstall

The Windows uninstaller SHALL offer, as an opt-in choice on its own page, deleting the app's data after the program files are removed: the settings store, voice profiles, logs, the models folder at its default location, the server cache, the downloaded yt-dlp fallback and the app's temp files. The page SHALL name the categories it removes and SHALL state that saved transcripts and meetings are kept.

#### Scenario: Opting in

- **WHEN** the user leaves the delete-data checkbox checked and finishes the uninstaller
- **THEN** the program files and the listed data categories are gone

#### Scenario: Opting out

- **WHEN** the user unchecks the delete-data option
- **THEN** only the program files are removed and every data folder stays

#### Scenario: The page is explicit

- **WHEN** the clean-uninstall page is shown
- **THEN** it lists every category it deletes and names the saved transcripts and meetings as kept

### Requirement: The installer offers a clean install over old data

The Windows installer SHALL offer the same data deletion when it finds data from a previous installation, applying it before the new version's first run. When no previous data exists the option SHALL NOT appear.

#### Scenario: Installing over an old installation

- **WHEN** the installer runs on a machine with existing app data and the user opts in
- **THEN** the old data is deleted and the new version starts with fresh defaults

#### Scenario: A first installation

- **WHEN** the installer runs with no previous app data
- **THEN** no clean-install option is shown

### Requirement: The transcripts catalog is never touched

A clean install or clean uninstall SHALL NOT delete, move or modify the saved transcripts and meetings, wherever they live: the cleanup SHALL resolve the configured projects folder before deleting anything and SHALL exclude it explicitly, covering both the default `Documents/Vibe` location and any user-chosen folder.

#### Scenario: The default catalog

- **WHEN** a clean uninstall runs with meetings saved in the default location
- **THEN** the projects folder and everything in it is untouched

#### Scenario: A relocated catalog

- **WHEN** the projects folder was configured to a custom location and a clean install runs
- **THEN** that folder is resolved from the settings before they are deleted, and it is untouched

### Requirement: A custom models folder is user data

A models folder the user configured outside the app's default location SHALL NOT be deleted by a clean install or uninstall, and the option's page SHALL say so.

#### Scenario: Models on another disk

- **WHEN** the models folder points at a user-chosen path and the user opts into a clean uninstall
- **THEN** the default models location is deleted and the custom folder stays

### Requirement: Linux purges, macOS documents

On Linux, removing the package SHALL keep the app's data and purging it SHALL delete the app's data categories, never the projects folder. On macOS, where the disk image has no installer pages, the manual cleanup path SHALL be documented to the same rule: what to delete and what never to delete.

#### Scenario: Removing on Linux

- **WHEN** the package is removed without purge
- **THEN** the app's data folders stay

#### Scenario: Purging on Linux

- **WHEN** the package is purged
- **THEN** the app's data categories are deleted and the projects folder is untouched

#### Scenario: Reading the macOS docs

- **WHEN** a macOS user follows the documented manual cleanup
- **THEN** the documents name the folders to delete and state that the projects folder must be kept
