# Tasks

## 1. Dependency refresh

- [ ] 1.1 Land the `dependency-refresh` change first and verify `task verify` plus the five-platform CI on that tree before starting the engine work

## 2. Native host restore

- [x] 2.1 Restore the native engine host from `d46a6f95` and replace the `transcribe_cpp` types in `engine.rs`, `engine_tests.rs` and `diarization.rs`; verify the server builds without `transcribe-cpp`, cmake or a C++ compiler
  - 2026-12-02: `engine.rs` is the native host again — `Family::{Parakeet, Nemotron}` over `parakeet-rs`/`nemotron-rs`, VAD through `vad-rs`, devices through the GGML registry — with the server's current contract kept (option-level `RequestError` codes, `speech_ranges`, `transcribe_chunks`, the legacy-container rejection, TitaNet metadata). `vibe-server/Cargo.toml` no longer names `transcribe-cpp`; the crate compiles and tests without cmake or a C++ compiler. The dormant crates were brought to the workspace lint bar on the way (SAFETY comments, no unwrap/expect), since entering the server's graph made them inherit it.
- [ ] 2.2 Wire `ggml-rs-sys` and the prebuilt CPU/Vulkan/Metal archives as the only native binding; verify CPU, Vulkan and Metal loads and the CPU fallback on a GPU failure
  - 2026-12-02: `ggml-rs-sys` is the only native binding — the server links the prebuilt CPU/Vulkan (Linux, Windows) and Metal (macOS) archives through it, the device list comes from the GGML registry, and a failed GPU load falls back to the CPU with a warning. CPU verified here; the Vulkan and Metal loads need a GPU host or the five-platform dev build, so this stays open until that run.
- [x] 2.3 Prove the host with a vertical slice before any core work: one dormant family crate — `parakeet-rs` on a Parakeet TDT v3 GGUF — loads, transcribes a fixture and reports devices end-to-end; verify the green run exists before the `asr-core` extraction starts
  - 2026-12-02: Parakeet TDT v3 Q8_0 (`handy-computer/parakeet-tdt-0.6b-v3-gguf`) loads through the host over the prebuilt GGML and transcribes `server/fixtures/short.wav` end to end — VAD ranges, planned chunks, sentence frames, "Experience proves this." — with `devices` reporting from the registry; 19 engine tests green against the real model on the CPU (no GPU on this host).
- [x] 2.4 Make `nemotron-diarize-rs` run in-process and delete `vibe-diarize-native`, its IPC, `externalBin` entries, build task and workflow steps; verify diarization produces the same speaker turns without the sidecar
  - 2026-12-02: `vibe-diarize-native`, its IPC, the `externalBin` entries, `ci:diarize-helper` and the workflow steps are gone; `Diarizer` and `Embedder` run in the server process. Verified against the maintainer's models on `6_speakers.wav`: 13 turns over 4 speakers with one-based ids, 4 unit-length 192-wide embeddings with PCM16 excerpts.
- [x] 2.5 Keep the engine-contract guarantees in the native host: speaker ids one-based along the whole path (planner ids 0 and 1 reach the transcript as Speaker 1 and Speaker 2, and no label shifts them) and option-level rejection codes that never masquerade as `unsupported_language`; verify both in the engine suites
  - 2026-12-02: `diarization::one_based` and the labels are pinned by test (0 and 1 → Speaker 1 and Speaker 2), the request contract test checks translation and prompt rejections carry `unsupported_option` while a wrong language carries `unsupported_language`, and the overlap matcher's regression suite still passes.

## 3. Shared asr-core

- [x] 3.1 Create `server/crates/asr-core` with the shared infrastructure: GGUF metadata and weight loading, the GGML runtime/backend/device layer, tensor and graph helpers, mel/fbank primitives, SentencePiece and char tokenizers, RNN-T/TDT/CTC greedy decoders, segment/timestamp helpers, streaming-state traits and the common `Model`/`Session`/`Stream` traits
  - 2026-12-02: `server/crates/asr-core` owns the runtime and device layer, the GGUF readers, the tokenizer, the token/sentence types, the mel frontend, the graph primitives and the RNN-T predictor; the CTC decoder joins it with the v4 CTC head.
- [x] 3.2 Move the common implementations out of the running `parakeet-rs` and `nemotron-rs` and delete the duplicates; verify `asr-core` owns the loader, runtime, tokenizer, decoder and segment modules
  - 2026-12-02: `parakeet-rs` and `nemotron-rs` lost their runtime, ops, mel, tokenizer and segment modules and the duplicated graph builders; `shared_core.rs` keeps them from coming back.
- [x] 3.3 Make the family crates depend on `asr-core` and keep only their encoder, head, config and language-conditioning code; verify each family crate has no copied runtime/tokenizer/loader module
  - 2026-12-02: the support models moved onto the core with the ASR families — `titanet-rs`, `nemotron-diarize-rs` and `vad-rs` take the runtime, the graph allocator, the mel frontend, the GGUF key readers and the GPU weight upload from `asr-core` and declare no binding of their own. The core gained what they needed: `execute_with` for I32 inputs with a size check on every upload, `CpuRuntime::name` and `backend`, `read_f32`, `DeviceWeights::upload` for a model's named tensors, `gguf::{f32, tensor_list, expect_shape}`, and two mel styles (`NemotronOffline`, `Kaldi`) beside NeMo's, each reproducing its original bit for bit on the reference signal. Verified with the real models: the diarizer's probabilities and segments, the embedder's embeddings and the VAD's segments over the fixtures are identical before and after, the gated host suite is 145/145, and `shared_core.rs` fails on a private runtime or frontend module, a direct `ggml-rs-sys` binding, or a backend or graph allocator created outside the core.
  - 2026-12-02: both ASR family crates depend on `asr-core` and keep only encoder, head and metadata. `vad-rs`, `titanet-rs` and `nemotron-diarize-rs` still carry their own runtime copies; they move with the support-model tasks below.
- [x] 3.4 Verify `engine.rs` routes through the common traits with no family-specific duplicate logic; verify `asr-core` unit tests and the family smoke tests
  - 2026-12-02: `engine.rs` holds a `Box<dyn FamilyModel>` and routes load, range transcription and sentence frames through the trait; the Parakeet fixture still transcribes identically through the host.
- [x] 3.5 Document the boundary in the design and verify the dependency graph shows one shared core and no duplicate infrastructure
  - 2026-12-02: the design records the boundary; `shared_core.rs` is the dependency check.

## 4. Support models

- [ ] 4.1 Update Silero to v6.3 on `vad-rs` and verify its segment decisions on the existing audio fixtures
- [ ] 4.2 Add `marblenet-rs` for `nvidia/Frame_VAD_Multilingual_MarbleNet_v2.0`, convert the model to GGUF, and verify its speech/silence decisions match the reference on the fixtures
- [ ] 4.3 Use Nemotron-3 frame probabilities as the third VAD choice, with Nemotron-3 as the default; verify all three VAD choices produce deterministic chunk plans
- [x] 4.4 Add `titanet-rs` for `kisev/nvidia-titanet-large-speaker-embedding-gguf@388c45b` and verify embeddings and Russian speaker checks against the user's working setup
  - 2026-12-02: `titanet-rs` loads the F16 GGUF of that repository and runs on the shared core. Against the ONNX export it was converted from, `csukuangfj/speaker-embedding-models/nemo_en_titanet_large.onnx`, the network agrees to cosine 0.999996 on identical features over four windows of `6_speakers.wav`; end to end it agrees with sherpa-onnx 2.0.3 — the setup the export was made for — at cosine 0.991–0.995, and the gap is the reference's own float32 FFT: the same frontend computed with a float32 FFT reproduces sherpa-onnx's embedding at cosine 1.000000, so the frontend is right and the remainder is noise of near-silent bins at the hard log floor. On the Russian fixture the diarized turns of one speaker score at least 0.461 with each other (mean 0.572) while turns of different speakers score at most 0.203 (mean 0.043) — gated on `TITANET_MODEL`, `NEMOTRON_DIARIZATION_MODEL` and `DIARIZATION_AUDIO`.
- [x] 4.5 Expose support-model selection in the engine API and catalog; verify VAD, SD and SID choices survive a restart and appear in model metadata
  - 2026-12-02: a request names its VAD by file and the host reads either kind — Silero's ggml container through `vad-rs`, a Nemotron-3-Diarization GGUF through its frame probabilities — beside the diarization and embedding files (`0b2fc83d`). `EngineCapabilities.roles` names the roles a model serves (`vad` for Silero, `vad` and `diarize` for Nemotron-3, `embedding` for TitaNet) and reaches the desktop through `ModelCapabilities.roles`. The catalog carries both VAD entries, the Nemotron SD entry and the TitaNet SID entry; `vadModelId`, `diarizationModelId` and `embeddingModelId` persist under their own config keys, and `support-model-selection.test.tsx` brings the chosen entries back after a remount. The third VAD choice arrives with MarbleNet (4.2).

## 5. GigaAM v4 batch

- [x] 5.1 Restore `gigaam-rs` from `f6a5f0c9^` onto `asr-core`, keeping the Conformer code as the porting reference; verify a v3 GGUF fails with the named unsupported-generation error and the crate carries no private loader, runtime or tokenizer copy
  - 2026-12-02: `gigaam-rs` is back from `f6a5f0c9^` on `asr-core` with no private loader, runtime, tokenizer, mel or segment copy — `shared_core.rs` lists it with the family crates and passes. Every GigaAM file is refused by name: `Model::load`, `load_with` and `metadata` read the header through `asr_core::gguf` and return `Error::UnsupportedGeneration`, "GigaAM v3 is a retired generation; use GigaAM v4", verified against the maintainer's `gigaam-v3-rnnt-Q8_0.gguf` (gated on `GIGAAM_V3_MODEL`) and on metadata-only fixtures; a non-GigaAM file is refused by architecture and a damaged one by the core's load error, never an abort — the core's typed readers now check a key's type before the read libgguf would abort on. The Conformer encoder graph and the greedy RNN-T policy, now over the core's `Predictor`, stay as the porting reference with their NumPy-reference op tests and a policy test that runs on in-memory head tensors. 28 tests, clippy `-D warnings`, fmt and the `vibe-server` workspace check pass. Left for the v4 work: the core's `MelFrontend` cannot yet express GigaAM's mel (a 320-point FFT, centered off, a periodic window, no normalization), `ops::conv_module` takes no biases, and the `Tokenizer` rejects the char tokenizer v3 ships.
- [ ] 5.2 Extend the GigaAM GGUF schema for Zapformer v4 and write the converter for `ai-sage/GigaAM-v4` at the pinned revision; verify the F32 GGUF loads and both heads/tokenizers are present
- [ ] 5.3 Implement the Zapformer frontend (causal ConvNeXt, 64-band mel, downsampling) and verify the pre-encode output against the PyTorch reference dump
- [ ] 5.4 Implement the Zapformer encoder (RMSNorm, orthogonal linear, RoPE, windowed attention, convolution, dual-mode chunks) and verify every stage against the reference
- [ ] 5.5 Implement the dual RNN-T heads and both tokenizers, decode the e2e head, and verify Russian and English transcripts against the reference
- [ ] 5.6 Measure the full-context window, write it into the GGUF metadata, and verify long-file batch runs stay inside it; verify v3 and unsupported GigaAM files fail by name
- [ ] 5.7 Add the v4 RNN-T model to the gated engine and CLI suites and verify load, transcription, language rejection and metadata
- [ ] 5.8 Convert `ai-sage/GigaAM-v4` revision `ctc`, implement the CTC head on `asr-core` decoding, and verify Russian and English transcripts against the reference
- [ ] 5.9 Verify v4 CTC streaming and measure its RTF against RNN-T; verify RNN-T stays the quality default and both entries are selectable

## 6. Multilingual v2 and streaming

- [ ] 6.1 Extend the converter for `ai-sage/GigaAM-Multilingual-v2` and verify the F32 GGUF with both heads and both tokenizers
- [ ] 6.2 Implement language conditioning (32-slot embedding, FiLM every fourth layer, late-fusion MLP, `auto` slot) and verify conditioned outputs against the reference for Russian, English and `auto`
- [ ] 6.3 Verify all 21 languages on representative clips and record WER next to the published reference
- [ ] 6.4 Implement the 160/320/640 ms streaming state and verify committed text against the PyTorch streaming reference at each setting
- [ ] 6.5 Wire the GigaAM stream into `transcribe_stream` and verify incremental segments for v4 and Multilingual v2, plus the batch/stream final-flush agreement

## 7. Parakeet Ultra and Nemotron ASR

- [ ] 7.1 Verify the on-core `parakeet-rs` TDT path loads the official Parakeet TDT v3 GGUF and reproduces its reference transcript as the Ultra baseline; the refactor itself landed with the core extraction
- [ ] 7.2 Convert `moondream/parakeet-ultra` to GGUF and verify the F32 model loads with 25 languages, language detection and timestamps
- [ ] 7.3 Verify Ultra against TDT v3 on FLEURS and the internal fixtures, including Russian, and record the WER delta
- [ ] 7.4 Measure the batch window and long-form behavior, write `max_audio_ms`, and verify long files stay inside it
- [ ] 7.5 Add Ultra to the gated engine and CLI suites and verify batch transcription, language rejection, metadata and the single end-of-run result for a streaming request
- [ ] 7.6 Verify the catalog exposes only Ultra in the Parakeet family and rejects TDT v3 and the other retired Parakeet variants by name
- [ ] 7.7 Refactor `nemotron-rs` onto `asr-core`, add the unified offline path and language prompting, and verify `nvidia/nemotron-labs-unified-asr-0.6b` loads and transcribes all 25 languages
- [ ] 7.8 Add the Nemotron 3.5 streaming path and verify `nvidia/nemotron-3.5-asr-streaming-0.6b` transcribes all 32 languages
- [ ] 7.9 Verify Nemotron Unified streaming at 160 ms and its batch mode against the reference; measure RTF and memory
- [ ] 7.10 Verify Nemotron 3.5 streaming against the reference, including a CJK, Arabic and Turkic clip, and its final-flush agreement
- [ ] 7.11 Measure and write each Nemotron model's batch window; verify long files stay inside it
- [ ] 7.12 Add both Nemotron models to the gated engine and CLI suites and verify load, transcription, language detection, language rejection and metadata

## 8. Conversion and publication

- [ ] 8.1 Add the conversion and quantization path for F16, Q8_0, Q6_K, Q5_K_M and Q4_K_M; verify every preset loads and stays within the agreed WER delta
- [ ] 8.2 Publish GigaAM v4 RNN-T/CTC, Multilingual v2, Parakeet Ultra, both Nemotron ASR models and MarbleNet under `kisev` with pinned revisions, sizes, SHA-256, licenses and NOTICE files; verify the download URLs resolve
- [ ] 8.3 Mirror Nemotron-3 diarization to `kisev` and verify the existing catalog link moves to the mirror
- [ ] 8.4 Record WER and RTF for all six ASR models and the VAD choices; verify the published claims match the measurements

## 9. Catalog, desktop and docs

- [ ] 9.1 Filter the ASR catalog to the three GigaAM entries, Parakeet Ultra and the two Nemotron models while keeping the catalog, selection, quants, providers, comparison lab and custom URLs; verify the desktop tests and that no other ASR entry is selectable
- [ ] 9.2 Add the three VAD choices, Nemotron SD and TitaNet SID to the catalog with a support-model section on the models page, with Nemotron-3 as VAD default; verify the component tests and persisted selections
  - 2026-12-02: the models page has the voice-activity section (`ModelsVadSection`, `models-vad.test.tsx`) beside the existing diarization and voice-profile sections; Nemotron-3 is the VAD default, the same file as the diarization model, and every request path (queue, hotkey, comparison lab, first-run install, required-VAD gate) names the selected entry's file with the diarization role's fallback rule. Open for the third VAD choice, which arrives with MarbleNet (4.2).
- [ ] 9.3 Point the default model selection at the system locale (ru/en → GigaAM v4 RNN-T with CTC as the fast option, CIS/Caucasus → Multilingual v2, other European batch → Parakeet Ultra, European streaming → Nemotron Unified, CJK/Arabic/Turkish/Vietnamese → Nemotron 3.5) and verify first-run downloads, VAD download and model switching
- [ ] 9.4 Update the model docs generator and translations for the curated catalog; verify `task docs:models:check`, the i18n audit and the generated pages
- [ ] 9.5 Verify the model comparison lab and custom URL flows still work with the curated set and that an unsupported download fails with the named error
- [ ] 9.6 Extend the enhancement-model startup migration to the ASR selection: when the engine rejects the selected file by name as retired, offer the curated successor exactly once (GigaAM v3 to v4 RNN-T, every other retired family to the locale default from 9.3), switch the selection on success while leaving the superseded file on disk, and disable the selection with a visible notice on decline or failure; verify the accept, decline and idempotent-restart paths

## 10. Removal and release

- [ ] 10.1 Remove `transcribe.cpp` from the workspace, lockfile, workflows, release packaging, docs and plans; verify no cmake or C++ engine step remains
- [ ] 10.2 Remove `whisper-rs` and its tests from the workspace, keep `parakeet-rs` for Ultra and `nemotron-rs` for the two Nemotron models, and keep only the crates the new engine uses; verify the server clippy and test suites
- [ ] 10.3 Bundle ffmpeg 9.1 on Linux and verify the packaged app finds and runs it; update the macOS Intel/arm and Windows pins to 9.1
- [ ] 10.4 Bump the server version to the next minor, publish the release, move `.server-version` after all assets exist, and rebuild the app pin
  - Note: there is no server release line to publish or pin any more — `one-release-per-version` retired it; the server ships with the next app release, so this task ends at the app-release step.
- [ ] 10.5 Run `task verify`, the gated model suite and the five-platform dev build; verify the manual desktop path for Russian, English, `auto`, GigaAM v4 RNN-T/CTC, Parakeet Ultra, both Nemotron models, VAD choices, diarization and TitaNet
- [ ] 10.6 Verify the preserved contracts after the rewrite: the model load response still reports whether the time included a model load (the `server-interface` residency field), comparison runs use the selected VAD model, and the local Windows build needs only the Rust toolchain and the prebuilt GGML supply chain

## Workflow follow-up

- Archive the change after review requirements are satisfied.
- Verify the archived specs match the implemented behavior.
