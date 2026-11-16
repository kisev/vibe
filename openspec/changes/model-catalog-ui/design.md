# Design

## Context

The models page already owns the speech-to-text catalog, and the speaker-separation settings show the diarization model as a single auxiliary entry with a download action, plus the embedding models as a selectable list. The diarization file is fixed in `config.diarizeModelFilename`; the server accepts a `diarize_model` path and routes Nemotron to the native helper and other architectures to transcribe.cpp.

## Decisions

- **One page, three sections.** Speech to text, Diarization and Voice profiles sit on the same models page, each with a header, a short role explanation, its own catalog and the active selection. The sections do not share filters or counts: a diarization model is not a smaller ASR model, and mixing them in one grid is what made the page feel oversized.
- **Diarization joins the catalog.** Entries carry `role: "diarize"` with repository, revision, size, hash and license, like every other model. The fixed filename constant becomes the migration default only; a fresh install selects the Nemotron entry, and the user can switch to Sortformer without a rebuild.
- **One active model per role.** `model.path` stays the ASR selection, `embeddingModelId` the voice-profile selection, and a new `diarizationModelId` names the diarization entry. The request builder resolves each id to a file and sends the path; a missing file behaves as today (diarization off with a warning, embeddings absent) instead of failing the transcription.
- **Selection requires an installed file.** A missing entry shows its size and a download action; the active choice can point at it, but the transcription path only sends it when the file passes the usability check. This keeps the setting honest without blocking a download.
- **Compact by density, not by hiding.** Each model is one row: name, role note, size and quant, install state, three actions at most (select, download, delete). Quants expand under the row rather than as separate cards. The page shows one section at a time in a stacked layout with sticky section headers, so a long ASR catalog does not push diarization off-screen.
- **Sortformer ships as the second diarization choice.** The server already runs it through transcribe.cpp; on a meeting where Nemotron collapses to one speaker, it is the fallback a person can try without a build.

## Risks / Trade-offs

- [A second diarization model doubles the catalogue work] → both entries are small and already verified; the catalog contract is the same as for ASR.
- [The active model points at a file the person deleted] → the usability check drops it from requests and the section shows the missing state with a download action.
- [Compact rows hide the model's purpose] → the role header and a one-line note stay visible, and the row keeps the provider link.
- [The setting is global, not per recording] → documented in the section; per-recording choice is a non-goal.
