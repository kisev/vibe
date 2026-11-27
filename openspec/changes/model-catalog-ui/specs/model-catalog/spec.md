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

## MODIFIED Requirements

### Requirement: One model surface

The models page SHALL remain the single surface for model selection, organized as one section per role — speech to text, diarization, and voice profiles — each with its own catalog and its own active selection. Within each section the catalog is the single list of that role's models, with installed files highlighted and sorted first, the URL download and folder actions folded in. Separate selector, library, and installed-models groups SHALL not coexist with it.

#### Scenario: Installed entry in the catalog

- **WHEN** a downloaded model matches a catalog entry by file name
- **THEN** that entry's row is visually set apart, carries an installed marker, leads the list, and offers select and reveal instead of a download for the installed quantization

#### Scenario: Installed file outside the catalog

- **WHEN** the models folder holds a file no catalog entry claims
- **THEN** it still appears above the catalog rows with select, reveal, and delete actions

#### Scenario: The active model

- **WHEN** an installed file is the active model of its role
- **THEN** its row is marked active and offers no duplicate select action

### Requirement: Honest entry metadata

Each catalog row SHALL show the name, a one-line role note, the size in megabytes, the quantization, and the install state; provider, languages, and streaming and translation availability for the chosen quantization SHALL live under the row, not on a featured card. Parameter counts and published benchmark scores are not shown — parameter counts read as a second, confusing size, and third-party benchmarks say nothing about the user's audio and hardware, which the comparison lab measures directly.

#### Scenario: Filtering the catalog

- **WHEN** the user filters by streaming, translation, language, or provider, or searches by name
- **THEN** only matching entries are shown, and an empty result states that nothing matches

#### Scenario: Card contents

- **WHEN** a catalog model is displayed
- **THEN** its row shows the name, the one-line role note, size in MB, the quantization, and the install state, and no benchmark score bars

#### Scenario: Per-quantization size

- **WHEN** the user switches a model's quantization
- **THEN** the shown size updates to that file's value

### Requirement: Limitations on the card

A catalog entry's limitations — single-language recognition without automatic language detection, no streaming, no translation — SHALL be shown with the entry, not in a separate group: in the compact-row layout they live with the entry's details under the row rather than on a featured card.

#### Scenario: Reading a card

- **WHEN** an entry lacks streaming, translation, or automatic language detection across several languages
- **THEN** its row states those limitations with the entry's details

#### Scenario: Fully capable entry

- **WHEN** an entry streams, translates, and handles language detection
- **THEN** its row shows no limitation notes

### Requirement: Auxiliary model state is visible

Diarization and voice-profile models are catalog entries with their own roles: their name, size and installed state SHALL show in their sections of the models page, and a missing entry SHALL offer its verified download there. The VAD model SHALL remain an internal support file rather than a catalog entry; its state stays visible outside the catalog, in settings, where the gate that needs it SHALL offer the verified download when the file is missing.

#### Scenario: Model installed

- **WHEN** a diarization or voice-profile model file is on disk and passes its integrity check
- **THEN** its models-page section names the model, shows its size and installed state, and can reveal it in the folder

#### Scenario: Model missing

- **WHEN** the file is absent or fails its checks
- **THEN** its section offers the verified download, and a successful download reports the model installed without a restart

#### Scenario: The VAD support file stays out of the catalog

- **WHEN** the models page lists its sections
- **THEN** the VAD model is not among the catalog entries, and the settings gate that needs it offers its download at the moment a model requiring VAD is selected

### Requirement: The auxiliary voice model is visible

The speaker-embedding models behind voice profiles are catalog entries now: the models page names them in the voice-profiles section with their size and installed state, and SHALL let the user choose which installed model is active. A missing embedding model SHALL offer its verified download in its section; an installed one SHALL offer reveal-in-folder. Whatever remains auxiliary — today the VAD support file — stays outside the catalog and visible in settings.

#### Scenario: Embedding model installed

- **WHEN** the speaker-embedding model file is on disk and passes its integrity check
- **THEN** the voice-profiles section names it with its size and installed state, and can reveal it in the folder

#### Scenario: Embedding model missing

- **WHEN** the file is absent or fails its checks
- **THEN** the row offers the verified download, and a successful download reports the model installed without a restart

#### Scenario: Choosing among embedding models

- **WHEN** more than one speaker-embedding model is installed
- **THEN** the section offers the choice, and the next transcript uses the chosen model
