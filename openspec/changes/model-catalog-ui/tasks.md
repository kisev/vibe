# Tasks

## 1. Catalog data

- [ ] 1.1 Add diarization entries with `role: "diarize"`: NVIDIA Nemotron-3-Diarization Q8_0 (current model) and Sortformer v2.1 Q8_0, each with repository, revision, size, hash, license and provider link; verify the entries parse and the hashes match the hosted files.
- [ ] 1.2 Keep the legacy `diarizeModelFilename` constants only as the migration default and download source; add the `diarizationModelId` config key with the Nemotron entry as its default.

## 2. Selection and requests

- [ ] 2.1 Resolve the active model per role in the transcription options: ASR from `model.path`, diarization from `diarizationModelId`, embeddings from `embeddingModelId`; send a path only when the file passes the usability check.
- [ ] 2.2 Migrate an existing install: the diarization preference defaults to the file the app used before, and a missing file shows the download state instead of failing.
- [ ] 2.3 Verify the server path for both diarization models: Nemotron through the native helper, Sortformer through transcribe.cpp, on the same audio.

## 3. The models page

- [ ] 3.1 Rebuild the models page as three sections (speech to text, diarization, voice profiles) with a role header, one-line explanation, its own catalog and the active selection; verify each section lists only its role.
- [ ] 3.2 Make the catalog compact: one row per model with name, role note, size, quant and install state, quants under the row, and at most three actions; verify a long ASR catalog keeps the other sections reachable.
- [ ] 3.3 Mark the active model in each section and switch it from the row; verify the selection persists and applies to the next transcription without a restart.
- [ ] 3.4 Keep download, delete and reveal actions per entry, including the missing-file state.

## 4. Validation and docs

- [ ] 4.1 Component tests: three sections with role-filtered entries, selecting an installed model, a missing selected file, and a compact row with quants.
- [ ] 4.2 Update the models docs: which roles exist, what each model does, and that the choice is global.
- [ ] 4.3 Acceptance: switch the diarization model on a real recording and see speaker turns from the chosen model; switch back.
