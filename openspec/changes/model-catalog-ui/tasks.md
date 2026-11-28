# Tasks

## 1. Catalog data

- [x] 1.1 Add diarization entries with `role: "diarize"`: NVIDIA Nemotron-3-Diarization Q8_0 (current model) and Sortformer v2.1 Q8_0, each with repository, revision, size, hash, license and provider link; verify the entries parse and the hashes match the hosted files. — Nemotron pinned at `d14499eb` (108541632 B, sha256 `a25f0268…`); Sortformer keeps the handy entry (`ae4afbb5`, Q8_0 139310336 B, sha256 `a5dacdc6…`), both checked against the Hugging Face API.
- [x] 1.2 Keep the legacy `diarizeModelFilename` constants only as the migration default and download source; add the `diarizationModelId` config key with the Nemotron entry as its default.

## 2. Selection and requests

- [x] 2.1 Resolve the active model per role in the transcription options: ASR from `model.path`, diarization from `diarizationModelId`, embeddings from `embeddingModelId`; send a path only when the file passes the usability check.
- [x] 2.2 Migrate an existing install: the diarization preference defaults to the file the app used before, and a missing file shows the download state instead of failing.
- [x] 2.3 Verify the server path for both diarization models: Nemotron through the native helper, Sortformer through transcribe.cpp, on the same audio. — `cargo test -p vibe-server diarization` (20 passed) covers the architecture dispatch: `nemotron3_diar` takes the native helper, `sortformer` takes transcribe.cpp. A same-audio listen-through remains part of the 4.3 acceptance.

## 3. The models page

- [x] 3.1 Rebuild the models page as three sections (speech to text, diarization, voice profiles) with a role header, one-line explanation, its own catalog and the active selection; verify each section lists only its role.
- [x] 3.2 Make the catalog compact: one row per model with name, role note, size, quant and install state, quants under the row, and at most three actions; verify a long ASR catalog keeps the other sections reachable.
- [x] 3.3 Mark the active model in each section and switch it from the row; verify the selection persists and applies to the next transcription without a restart.
- [x] 3.4 Keep download, delete and reveal actions per entry, including the missing-file state.
- [x] 3.5 Show the entry details under the compact row: languages, streaming and translation availability for the chosen quantization, and the entry's limitations. The row carries name, role note, size, quant, install state and the provider link today; the rest is reachable only through the section filters, so the honest-metadata and limitations requirements are not yet met without a featured card.
  - Verified: each compact row carries a Details disclosure that expands under it — languages as base codes capped at five with `+N` (mirroring the models docs page), streaming and translation availability (a check with the capability name when present, the existing `modelLimitation*` notes when not), and the single-language-without-detection limitation; a fully capable entry shows the positive facts and no limitation notes, per the spec. `models-catalog.test.tsx` pins all three shapes.

## 4. Validation and docs

- [x] 4.1 Component tests: three sections with role-filtered entries, selecting an installed model, a missing selected file, and a compact row with quants.
- [x] 4.2 Update the models docs: which roles exist, what each model does, and that the choice is global.
- [ ] 4.3 Acceptance: switch the diarization model on a real recording and see speaker turns from the chosen model; switch back. — Not run here: needs the app and a meeting recording. The switch path, request path and missing-file fallback are covered by unit and component tests.
