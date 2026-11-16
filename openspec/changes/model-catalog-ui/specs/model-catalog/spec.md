# Spec Delta

## ADDED Requirements

### Requirement: The models page has one section per role

The models page SHALL present three sections — speech to text, diarization, and voice profiles — each with its own catalog, a one-line explanation of the role, and its own active selection. Entries SHALL NOT be merged into one grid across roles.

#### Scenario: Opening the models page

- **WHEN** the person opens the models page
- **THEN** the three role sections are visible with their own catalogs and the active model of each is marked

#### Scenario: Roles stay apart

- **WHEN** a diarization model is listed
- **THEN** it appears in the diarization section only and not among the speech-to-text models

### Requirement: The active model is selectable for every role

Each role SHALL have exactly one active model chosen in its section, and a change SHALL apply to the next transcription without a restart. A selected model whose file is missing SHALL show its download action, and the request SHALL omit that role instead of failing the transcription.

#### Scenario: Switching the diarization model

- **WHEN** the person selects another diarization model that is installed
- **THEN** the next transcription sends that model's path and the speaker turns come from it

#### Scenario: The selected file is gone

- **WHEN** the active diarization model's file is missing
- **THEN** its section shows the download action and the transcription runs without diarization, with a warning, rather than failing

### Requirement: Diarization models are catalog entries

Diarization models SHALL come from the catalog with the `diarize` role and carry repository, revision, size, hash and license, and SHALL be installable, selectable and deletable like any other model. The catalog SHALL offer at least NVIDIA Nemotron-3-Diarization and Sortformer v2.1.

#### Scenario: A second diarization choice

- **WHEN** the person downloads and selects Sortformer v2.1
- **THEN** the next diarization run uses it, and the previously selected model stays installed and selectable

### Requirement: The catalog is compact

The model list SHALL show one row per model with its name, a one-line role note, size, quant and install state, SHALL expose quants under the row rather than as separate cards, and SHALL NOT give every entry the space of a featured card.

#### Scenario: A long catalog

- **WHEN** the speech-to-text catalog holds many entries
- **THEN** the page stays scannable and the diarization and voice-profile sections remain reachable without scrolling past a card per entry
