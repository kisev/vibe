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

The catalog SHALL offer Silero v6.3, MarbleNet v2.0 and Nemotron-3 as VAD choices, SHALL offer Nemotron-3 as the diarization model, and SHALL offer TitaNet-Large as the speaker-identification model. The models page SHALL carry a support-model section beside the three role sections, where the VAD and speaker-identification choices are selected; the diarization choice is selected in its role section. The VAD default SHALL be Nemotron-3.

#### Scenario: VAD choice

- **WHEN** the support section of the models page is opened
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

### Requirement: Curated picks group under the Vibe provider

The catalog SHALL display the officially picked models — the `vibe-app` repository entries that survive curation — under the Vibe provider, regardless of which repository hosts the file. The attribution SHALL be maintained by the fork independently of the vendored catalog copy, so refreshing the upstream catalog data does not silently re-group them. The whisper model line the download page used to link to is retired with the C++ engine and SHALL NOT appear in the catalog.

#### Scenario: Curated picks under the Vibe filter

- **WHEN** the settings catalog is filtered by the Vibe provider
- **THEN** the curated Parakeet and Nemotron entries appear, and each entry is downloadable and installable exactly as its catalog metadata describes; no whisper entry is listed

#### Scenario: A catalog refresh keeps the grouping

- **WHEN** the vendored handy catalog copy is refreshed from upstream and an officially picked model is still present
- **THEN** the entry keeps its Vibe provider attribution; an id that no longer exists upstream simply disappears from the group with no dangling reference

#### Scenario: Hosting origin stays visible

- **WHEN** an officially picked entry's card or link is inspected
- **THEN** the entry still links to its actual repository, so the user can see where the file lives even though the provider group says Vibe

### Requirement: The diarization model is a catalog entry

The diarization model SHALL come from the catalog with the `diarize` role and carry repository, revision, size, hash and license, and SHALL be installable, selectable and deletable like any other model. The catalog SHALL offer NVIDIA Nemotron-3-Diarization as the diarization model, running in-process; the Sortformer v2.1 entry is retired with the C++ engine that was its only host.

#### Scenario: The diarization entry

- **WHEN** speaker diarization is enabled
- **THEN** the selected model is Nemotron-3, it runs in-process, and it is installed, selected and deleted through its catalog entry like any other model

#### Scenario: A retired diarization selection

- **WHEN** Sortformer v2.1 was installed and selected
- **THEN** the startup migration offers the curated successor exactly once, and on decline or failure disables the selection with a visible notice while leaving the superseded file on disk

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

### Requirement: The models page has one section per role

The models page SHALL present four sections — speech to text, diarization, voice profiles, and support — each with its own catalog, a one-line explanation of its role, and its own active selection. Entries SHALL NOT be merged into one grid across sections; the VAD and speaker-identification choices live in the support section.

#### Scenario: Opening the models page

- **WHEN** the person opens the models page
- **THEN** the four sections are visible with their own catalogs and the active model of each is marked

#### Scenario: Roles stay apart

- **WHEN** a diarization model is listed
- **THEN** it appears in the diarization section only and not among the speech-to-text models

#### Scenario: A support model stays in its section

- **WHEN** a VAD model is listed
- **THEN** it appears in the support section only and not among the role catalogs

### Requirement: Installed files use canonical names

Labels for installed model files SHALL use the catalog's canonical model name and the published quantization spelling (`Q8_0`), auxiliary models SHALL be named as their projects name them, and a file the catalog does not know SHALL read as a spaced name that keeps acronyms and quantization tokens intact — never `Q8 0`.

#### Scenario: A catalog model on disk

- **WHEN** an installed file matches a catalog entry
- **THEN** its label is the entry's name with the quantization key, e.g. `GigaAM v4 RNN-T · Q8_0`

#### Scenario: An unknown file

- **WHEN** an installed file matches no catalog entry
- **THEN** its label keeps acronyms and quantization spelling readable, e.g. `My Custom Model Q5_K_S`

## REMOVED Requirements

### Requirement: Auxiliary model state is visible

**Reason**: Every support model — VAD, diarization and speaker identification — is now a selectable catalog entry with its own section on the models page; no auxiliary model remains outside the catalog.

**Migration**: Use `Support models are selectable` and `The models page has one section per role` in `model-catalog`.

### Requirement: The auxiliary voice model is visible

**Reason**: The speaker-embedding models are voice-profile catalog entries, installed, selected and inspected like any other model; the auxiliary outside-the-catalog surface is gone.

**Migration**: Use `Support models are selectable` and `The active model is selectable for every role` in `model-catalog`.

### Requirement: Official vibe picks group under the Vibe provider

**Reason**: The whisper model line the requirement mandates as downloadable Vibe-provider entries is retired with the C++ engine; the grouping is re-specified for the curated set.

**Migration**: Use `Curated picks group under the Vibe provider` in `model-catalog`.

### Requirement: Diarization models are catalog entries

**Reason**: The diarization catalog narrows to Nemotron-3 — Sortformer v2.1, the second choice, is retired with the C++ engine that was its only host — so the plural requirement is re-specified for the single entry.

**Migration**: Use `The diarization model is a catalog entry` in `model-catalog`.
