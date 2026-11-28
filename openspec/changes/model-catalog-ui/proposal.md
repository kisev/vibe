# Proposal

## Why

The app runs three kinds of models: speech-to-text, diarization (who spoke when), and the speaker-embedding model behind voice profiles. Only two of the three are real choices. Speech-to-text has a catalog and an active model. Embeddings have a selection, but the catalog holds a single entry. Diarization is not selectable at all: its file name, URL and hash live in constants, so the model the app uses cannot be changed without a rebuild.

The models page also mixes roles into one large catalog. Cards are big, the same visual weight is given to a model the person will never load, and the three roles are not separated.

## What Changes

- One models page with three sections — Speech to text, Diarization, Voice profiles — each with its own compact catalog and an active selection.
- Diarization models become catalog entries with repository, revision, size and hash. The first entries are NVIDIA Nemotron-3-Diarization Q8_0 (today's model) and Sortformer v2.1 Q8_0, both of which the server already runs.
- The active diarization model becomes a preference (`diarizationModelId`) instead of `config.diarizeModelFilename`; the old constant remains only as the migration default and download source.
- The catalog layout becomes compact: denser rows with name, role note, size, quant and install state, and the action that applies to that state.
- The embedding section keeps its selection and gains room for a second model without a layout change.
- The first run installs the whole default set, not just the speech-to-text model: the default diarization and voice-profile models download with it, so no role opens on an "active" model that is not on disk.
- A row whose entry ships a single quantization shows it as a label instead of a chooser, and the active mark only appears when the selected file is installed.

## Capabilities

- `model-catalog` (modified): one models surface with a section and a selectable active model per role, diarization and voice-profile entries that live in the catalog like any other model, and compact rows that carry the entry metadata and limitations the featured cards used to hold.

## Impact

The models page and its speaker-model section, the catalog data files, the config keys and preference provider, the transcription request builder, the diarization model download path, and the docs that describe which model runs.

## Non-Goals

- Training, converting or hosting new checkpoints.
- Choosing a different model per recording (the setting stays global).
- Automatic model switching based on language or audio.
- Changing the server: it already accepts any `diarize_model` path and routes by architecture.
