# Spec Delta

## ADDED Requirements

### Requirement: Curated ASR catalog

The bundled ASR catalog SHALL list only GigaAM v4 RNN-T, GigaAM v4 CTC, GigaAM Multilingual v2 RNN-T, Parakeet Ultra, Nemotron Labs Unified ASR 0.6B and Nemotron 3.5 ASR Streaming 0.6B, and SHALL NOT list any other ASR family even when an upstream catalog package carries it.

#### Scenario: Six ASR entries

- **WHEN** the models settings list is opened
- **THEN** the ASR entries are GigaAM v4 RNN-T, GigaAM v4 CTC, GigaAM Multilingual v2, Parakeet Ultra and the two Nemotron models

#### Scenario: Upstream catalog still carries other families

- **WHEN** the vendored catalog package contains Whisper, Parakeet TDT v3, other Nemotron ASR or other ASR entries
- **THEN** those entries are filtered out and cannot be selected

### Requirement: Support models are selectable

The catalog SHALL offer Silero v6.3, MarbleNet v2.0 and Nemotron-3 as VAD choices, SHALL offer Nemotron-3 as the diarization model, and SHALL offer TitaNet-Large as the speaker-identification model.

#### Scenario: VAD choice

- **WHEN** the VAD setting is opened
- **THEN** Silero, MarbleNet and Nemotron-3 are selectable, and Nemotron-3 is the default

#### Scenario: Diarization model

- **WHEN** speaker diarization is enabled
- **THEN** the selected model is Nemotron-3 and it runs in-process

#### Scenario: Speaker identification

- **WHEN** speaker identification is used
- **THEN** the selected model is TitaNet-Large

### Requirement: Artifacts are published under the project account

New and mirrored model files SHALL be pinned to the `kisev` Hugging Face account with an exact revision, size and SHA-256, and the catalog SHALL link to that revision.

#### Scenario: New model download

- **WHEN** a GigaAM v4 RNN-T/CTC, Multilingual v2, Parakeet Ultra, Nemotron ASR or MarbleNet file is downloaded
- **THEN** it comes from `kisev` at the pinned revision and passes the size and hash check

#### Scenario: Nemotron mirror

- **WHEN** the Nemotron-3 diarization model is downloaded
- **THEN** the pinned file resolves from the `kisev` mirror

## MODIFIED Requirements

### Requirement: The catalog lists only models the engine can load

The catalog SHALL show only entries the bundled engine can load, and files in containers the engine refuses (the legacy whisper `.bin`) SHALL not appear as catalog entries at all. A future entry whose family needs a newer engine than bundled is filtered the same way — the settings catalog is a chooser of things that work here, not an archive.

#### Scenario: Legacy container

- **WHEN** the vibe layer knows a legacy `.bin` file

- **THEN** it is absent from the settings catalog and from the generated docs

#### Scenario: Supported models are unaffected

- **WHEN** a catalog entry's family is supported by the installed engine
- **THEN** it downloads and becomes selectable as usual

#### Scenario: Curated GigaAM entries

- **WHEN** the two GigaAM entries are shown
- **THEN** both load with the native engine and are selectable
