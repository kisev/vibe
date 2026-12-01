# Design

## Context

See `proposal.md` for the motivation. The constraints that shape this design:

- `transcribe.cpp` is the only ASR engine today; the old Rust host and most of
  its crates are still in the tree, dormant. Upstream vibe still uses that Rust
  stack.
- This change archives last. Its model-catalog delta targets the main-spec
  state after `review-remediation`, `model-catalog-ui`, `local-server-build`
  and the recording/video changes have archived; the chained MODIFIED and
  REMOVED headers name their targets exactly.
- `d46a6f95` is the last native host: a 527-line `engine.rs` over
  `whisper-rs`, `parakeet-rs`, `nemotron-rs`, `gigaam-rs` and `vad-rs`.
- `gigaam-rs` v3 at `f6a5f0c9^` already reads the same GGUF keys
  (`stt.gigaam.*`, `general.*`) the current GigaAM v3 GGUFs use. It is the base
  for Zapformer v4/MLv2.
- `nemotron-diarize-rs` is a Rust library over the prebuilt GGML and already
  exports the speaker turns. `vibe-diarize-native` exists only because two
  GGML builds cannot share a binary; removing `transcribe.cpp` removes that
  reason.
- TitaNet is already published as
  `kisev/nvidia-titanet-large-speaker-embedding-gguf@388c45b` with F16 and
  Q8_0 files.
- Parakeet Ultra is a CC-BY-4.0 TDT fine-tune of Parakeet TDT 0.6B v3 with the
  same tokenizer and 25 European languages. It is better than the base model
  on every published benchmark, and the existing `parakeet-rs` TDT path fits
  it.
- Nemotron Labs Unified ASR 0.6B is a 25-language FastConformer RNNT model
  with offline and buffered 160 ms streaming; Nemotron 3.5 ASR Streaming 0.6B
  is a 32-language streaming RNNT model. Both fit the dormant `nemotron-rs`
  path, which needs streaming and refactoring work.
- The catalog, model selection, quantization choice, provider metadata,
  comparison lab and custom URL downloads are product features and stay.

## Goals / Non-Goals

**Goals:**

- One native Rust engine and one GGML runtime in the server.
- Six curated ASR models, three VAD choices, one SD model and one SID model,
  all data-driven through the catalog.
- One shared infrastructure core, with no duplicated loader, runtime,
  tokenizer, decoder or segment code across families.
- No C++ engine, no cmake, no fork and no diarization sidecar.
- The dependency refresh lands first; this change starts from it.

**Non-Goals:**

- Supporting Whisper, Parakeet TDT v3 or the other Parakeet variants, other
  Nemotron ASR variants, GigaAM v3, Sortformer or any other ASR family.
- Adding Qwen3-ASR speech-LLMs or general audio LLMs such as GigaChat Audio
  and Omni; they are research only and do not ship.
- Translation, word timestamps or a separate language-identification model.
- Removing catalog features the user did not approve removing.
- Reworking the desktop flows beyond model data and capability-driven gating.

## Decisions

- **Restore the native host instead of inventing one.** `engine.rs` returns to
  the `d46a6f95` shape, adapted to the current server API. The engine enum has
  the two GigaAM models, Parakeet Ultra, the two Nemotron models and a
  support-model bundle; no `transcribe_cpp` types remain. The host lands before
  any shared core exists: it first routes the dormant `parakeet-rs` and
  `nemotron-rs` crates, and a vertical slice — the host transcribing a TDT v3
  GGUF through `parakeet-rs` — proves the prebuilt GGML path end-to-end before
  the `asr-core` extraction starts.
- **Link the prebuilt GGML.** `ggml-rs-sys` becomes the only native binding;
  CPU, Vulkan and Metal archives come from the existing `libs:fetch` supply
  chain. The build no longer needs cmake or a C++ compiler. Bindings may be
  committed to remove the libclang build dependency later.
- **Shared `asr-core`, family-owned graphs.** The GGUF loader, GGML
  runtime/backend/device layer, tensor and graph helpers, mel/fbank primitives,
  tokenizers, RNN-T/TDT/CTC decoders, segment/timestamp helpers, streaming
  state and the common `Model`/`Session`/`Stream` traits live in `asr-core`.
  `gigaam-rs`, `parakeet-rs` and `nemotron-rs` keep only their encoder, head,
  config and language-conditioning code. We deliberately do not build a
  universal graph DSL: the encoder graphs genuinely differ, and forcing them
  into one abstraction would hide more than it shares.
- **ASR is a curated allowlist over the catalog.** The catalog UI, providers,
  quants, comparison and custom URLs stay; the ASR list is filtered to
  `gigaam-v4-rnnt`, `gigaam-v4-ctc`, `gigaam-multilingual-v2-rnnt`,
  `parakeet-ultra`, `nemotron-labs-unified-asr-0.6b` and
  `nemotron-3.5-asr-streaming-0.6b`. The vendored upstream catalog may remain
  as a data source for support entries, but it is not an ASR source.
- **GigaAM v4/MLv2 are one crate.** `gigaam-rs` keeps the Conformer code only as
  a reference during the port; the shipped engine implements the Zapformer
  frontend, encoder, RNN-T and CTC heads, paired tokenizers, language
  conditioning and streaming state. v3 GGUFs fail with a named
  unsupported-generation error.
- **GigaAM v4 CTC is the fast tier.** It is a separate checkpoint and decoder,
  not a duplicate: it trades WER for lower decoding latency while keeping the
  same languages and streaming support. RNN-T stays the quality default; both
  are catalog entries.
- **Parakeet Ultra reuses `parakeet-rs`.** Ultra is a TDT model with the same
  tokenizer and shape as TDT v3, so the dormant `parakeet-rs` path returns with
  a converter and the Ultra GGUF instead of a new implementation. It is
  batch-only; GigaAM owns streaming.
- **Nemotron keeps `nemotron-rs`, refactored.** The crate gains the unified
  offline/buffered path and the cache-aware streaming path, language prompting
  and its own windows. Nemotron Labs Unified is the European streaming model;
  Nemotron 3.5 is the 32-language streaming model. Both are batch-capable
  through the same engine.
- **What `asr-core` owns, and how a family uses it.** The crate is the one
  home of the shared infrastructure, and a family crate may not carry a copy
  of any of it (`server/crates/vibe-server/tests/shared_core.rs` fails the
  build otherwise): `runtime` (the CPU/GPU backend, the graph allocator and
  the thread count), `devices` (`LoadOptions`, the registry's GPU list and
  the weight upload), `gguf` (the typed metadata readers), `tokenizer` (the
  SentencePiece tokens, blank and unknown ids, byte-fallback decode),
  `segment` (`Token`, `Transcription`, `Sentence`, the sentence splitter),
  `mel` (`MelFrontend`, with the two places the exports differ as options:
  the RNN-T frame count and the per-feature normalisation), `ops` (the
  Conformer primitives, with the convolution module's padding and norm as
  `ConvStyle`) and `decoder` (the `Predictor`: the embedding lookup and the
  LSTM step graph every greedy policy drives, through a `PredictorModel`
  trait the family model implements). A family keeps its encoder graph, its
  greedy policy, its `read_info` and its tensor catalog; the host reaches a
  loaded family through the `FamilyModel` trait (`transcribe_range`,
  `sentences`, `frame_samples`) and never matches on which one is loaded.
  The support-model crates (`vad-rs`, `titanet-rs`, `nemotron-diarize-rs`)
  still carry their own runtime copies and move onto the core with the
  support-model work.
- **Every kept crate is refactored onto `asr-core`.** `gigaam-rs`,
  `parakeet-rs`, `nemotron-rs`, `vad-rs` and `nemotron-diarize-rs` are brought
  to the current style, API and test bar; none is revived unchanged, and no
  family keeps a private copy of the shared loader/runtime/tokenizer/decoder.
- **Support models share the engine process.** Silero v6.3 stays on `vad-rs`;
  MarbleNet v2.0 gets a small `marblenet-rs`; Nemotron-3 VAD uses the
  diarizer's frame probabilities; Nemotron-3 SD links through
  `nemotron-diarize-rs`; TitaNet-Large gets `titanet-rs` and reuses the
  published GGUF. `vibe-diarize-native` is deleted.
- **The models page grows a support section.** VAD and speaker-identification
  selections are made in a fourth, support-model section beside the three role
  sections; entries never merge across sections. `Auxiliary model state is visible` and `The auxiliary voice model is visible` are removed — every
  support model is a catalog entry now.
- **Sortformer is deliberately retired.** Its only host was `transcribe.cpp`;
  porting it to the native engine mid-rewrite is not worth the scope. The
  diarization catalog narrows to Nemotron-3, and the startup migration handles
  a retired Sortformer selection like any other retired family. A later change
  can port it if the one-speaker fallback case matters.
- **The engine contract keeps the remediated guarantees.** One-based speaker
  ids along the whole path and option-level rejection codes are re-specified
  in `asr-engines/native`, and the model load response keeps reporting
  residency as the `server-interface` capability requires.
- **LID is not a model.** GigaAM v4 is ru/en by contract; Multilingual v2 uses
  its built-in `auto` slot. No VoxLingua or other LID model ships.
- **The catalog stays, the data is owned here.** New GGUFs and the Nemotron
  mirror live under `kisev` with exact revisions, sizes and hashes. The provider
  map adds `kisev`; existing `vibe-app` links move where the artifact moves.
- **Retired selections migrate, not just fail.** The existing
  enhancement-model startup migration covers the ASR selection: when the
  engine rejects the selected file by name, the app offers the curated
  successor exactly once (GigaAM v3 to v4 RNN-T, every other retired family to
  the locale default), switches on success and leaves the superseded file on
  disk; a declined or failed offer disables the selection with a visible
  notice.
- **ffmpeg 9.1 is bundled everywhere.** evermeet for macOS Intel, osxexperts
  for macOS arm, gyan for Windows, a pinned Linux build for Linux.
- **Cache schema bumps once.** The engine identity and support-model selection
  are part of the key; old entries are orphaned rather than mixed.
- **Upstream sync narrows.** Desktop and shared app changes still merge; the
  server engine is fork-owned and upstream `server/` changes are skipped or
  adapted.

## Risks / Trade-offs

- [The cutover is atomic] → two GGML builds cannot link into one binary, so
  the native engine and `transcribe.cpp` never coexist in a release. The
  change lands on `dev` commit by commit, but no server release, no
  `.server-version` bump and no app pin move until every curated ASR model,
  the three VAD choices, the diarizer and TitaNet pass their gated suites on
  `task verify`; intermediate states ship as dev builds only.
- [Zapformer on Rust is the project] → staged parity against the official
  PyTorch model at F32, then the quant matrix; no catalog entry before parity.
- [MarbleNet/TitaNet/Silero v6.3 ports are new code] → implement them behind
  the same GGML runtime and validate each against its reference embeddings or
  VAD decisions before the catalog points at them.
- [Parakeet Ultra is a third-party fine-tune] → validate it against the
  official TDT v3 reference on FLEURS before publishing; keep TDT v3 out of
  the catalog so there is one Parakeet entry.
- [Nemotron Unified streaming is buffered, not cache-aware] → measure its RTF
  and memory at 160 ms before making it the European streaming default; keep
  Nemotron 3.5 as the cache-aware alternative.
- [Dependency majors break the tree] → the separate `dependency-refresh` lands
  first, green on `task verify` and CI.
- [Shared core turns into an over-generalized graph DSL] → share
  infrastructure only; encoder and head graphs stay family-owned, and the
  dependency graph is reviewed for duplicate modules.
- [Old installed ASR files stop loading] → the native loader names the
  unsupported model and points at the catalog, and the existing
  enhancement-model startup migration offers the curated successor exactly
  once (GigaAM v3 to v4 RNN-T, every other retired family to the locale
  default) while leaving the superseded file on disk.
- [TitaNet is English-trained] → the user already validates it on Russian;
  keep it as the SID model and record the checks.
- [License obligations] → ship the NVIDIA Open Model License and NOTICE for
  MarbleNet and Nemotron-3, OpenMDW-1.1 for both Nemotron ASR models,
  CC-BY-4.0 for TitaNet, Parakeet Ultra and TDT v3, MIT for GigaAM, and the
  corresponding notices in the model repositories.

## Migration Plan

1. Land `dependency-refresh` first.
1. Restore the native host and prove the stack with a vertical slice — the
   host transcribing a TDT v3 GGUF through `parakeet-rs` — plus in-process
   diarization; no `transcribe.cpp` in the build.
1. Extract `asr-core` from the now-running crates, delete the duplicated
   infrastructure, and land the support models on the core.
1. Port GigaAM v4 RNN-T batch, then v4 CTC, then Multilingual v2, then
   streaming; bring Parakeet Ultra through `parakeet-rs`; bring the two
   Nemotron models through a refactored `nemotron-rs`.
1. Publish the GGUFs under `kisev` and switch the catalog to the six ASR
   entries plus the three VAD choices, Nemotron SD and TitaNet SID; the
   startup migration offers a curated successor to a retired selection.
1. Remove `transcribe.cpp`, the old ASR crates and the diarization sidecar.
   The release gate is `task verify` with every curated and support model's
   gated suite green — only then the server release, `.server-version` and
   the app pin.
1. Rollback is the previous server release and the previous catalog data; old
   model files remain on disk.

## Open Questions

None. Default quantization is Q8_0; the catalog still offers other quants.
