# Tasks

## 1. Catalog data

- [x] 1.1 Add diarization entries with `role: "diarize"`: NVIDIA Nemotron-3-Diarization Q8_0 (current model) and Sortformer v2.1 Q8_0, each with repository, revision, size, hash, license and provider link; verify the entries parse and the hashes match the hosted files. — Nemotron pinned at `d14499eb` (108541632 B, sha256 `a25f0268…`); Sortformer keeps the handy entry (`ae4afbb5`, Q8_0 139310336 B, sha256 `a5dacdc6…`), both checked against the Hugging Face API.
- [x] 1.2 Keep the legacy `diarizeModelFilename` constants only as the migration default and download source; add the `diarizationModelId` config key with the Nemotron entry as its default. — Amended in the acceptance pass: every consumer now resolves the catalog entry, so the fixed URL and integrity constants are gone; the filename stays only as the legacy display and auxiliary-name reference.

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

## 5. Findings from the first manual acceptance run

- [x] 5.1 Quantization is stated, not offered, unless it is a real choice: a single-file entry prints its one file as a label, and so does an id-selected role (diarization, voice profiles), whose request always names the entry's preferred file — the expander stays only on the path-selected speech-to-text role with two or more files, and a file left from an older pick keeps a delete action even when the requested one is missing; verify in `models-catalog.test.tsx` (single-file row has no quantization control, an id-selected row shows the requested quant and downloads that file, a stale quantization stays deletable, the speech-to-text row still expands and switches the size)
- [x] 5.2 The active badge only appears with the selected file installed: a selected model whose file is missing shows a selected-but-not-downloaded state and the verified download instead of `Active` beside `Not downloaded`, still leads the list, and flips to Active once the download lands; a stored id that names no catalog entry marks the entry the request actually falls back to, so the file in use is never left looking unselected and deletable; verify in `models-catalog.test.tsx` and `models-speaker.test.tsx`
- [x] 5.3 The first run installs the whole set: after the speech-to-text model, setup installs the models the diarization and voice-profile selections point at (the defaults on a fresh install), resolved exactly as the transcription request resolves them, with their catalog size and hash through the shared registry and with the setup progress screen held until they finish; a switched-off role is skipped, an empty diarization id falls back to the default entry, an unknown embedding id installs nothing, and a failure is logged without blocking the app; verify in `model-selection.test.ts` (skipped when usable, the selected entry downloaded with the catalog integrity, a switched entry instead of the default, an unknown id skipped, disabled roles untouched, a failed download not stopping the other)
- [ ] 5.4 Rebuild the local Windows installer after the fixes and re-run the clean-install first launch (build #8 at commit 3fadbffe: `C:\Users\kisev\vibe-build\target\release\bundle\nsis\vibe_1.0.0-local.20261128T2310.3fadbffe_x64-setup.exe`, 48.57 MiB, local server 1.2.0; the rebuild itself is done): the speech-to-text, diarization and voice-profile rows all end installed with no download action, no Active mark without its file, and no quantization expander on a single-file entry
- [x] 5.5 The single-file and active-mark rules carry their own spec scenarios and the first-run set is a requirement, not an implementation detail; verify with `openspec validate model-catalog-ui --strict`
- [x] 5.6 Every path that installs or checks a role model resolves the selection the same way: the transcription request, the models page, the setup install, the diarization toggle and the startup migration all use `diarizationEntryFor`/`embeddingEntryFor` with the default diarization fallback, so a switched entry is enabled and revalidated against its own file and a stale id marks the entry the request uses; verify in `models-speaker.test.tsx` (stale id), `diarization-migration.test.ts` (switched entry revalidated, download integrity from the catalog) and `model-gates.test.tsx` (the toggle installs the selected entry, falls back for a stale id, stays off when declined)

## 6. Findings from the review of the acceptance fixes

- [x] 6.1 The startup migration's prompt described the old fixed model ("changed format", "~108MB"): the question now names the resolved entry and its real size (`{name}`, `{size}`) and drops the format-change story, so a switched entry is offered honestly. Verified by `diarization-migration.test.ts` and the i18n audit.
- [x] 6.2 An unresolvable selection was conflated with a refusal: the migration now logs the catalog condition, returns `unresolved`, and leaves the persisted switch alone instead of disabling it with the refusal notice. Verified by a dedicated test.
- [x] 6.3 The entry-plus-file resolution lived in five places: `diarizationFileFor` / `embeddingFileFor` return `{ entry, file }` and are used by the request resolvers, the models page, the setup install, the toggle gate and the migration. Verified by `catalog.test.ts` and the updated call sites.
- [x] 6.4 The sweep returned silently when the catalog resolved nothing: it now logs the skip while keeping the no-throw contract. Verified by the migration suite compiling against the branch.
- [x] 6.5 The startup effect read `diarizationModelId` without declaring it as an input: the dependency list matches the reads. Verified by the desktop suite.
- [x] 6.6 The shared selection hook returned a `selected` value nobody consumed: it returns only `activeId` and `activePath`. Verified by the models-page tests.
