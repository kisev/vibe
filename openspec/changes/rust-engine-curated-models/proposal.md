# Proposal

## Why

The server runs every ASR family through `transcribe.cpp`, a C++/cmake
dependency. Supporting GigaAM v4 there already required a fork, and the fork
would be a permanent second product. The app is narrowing to a curated set, so
the reason for the broad C++ engine disappears. A native Rust engine over the
prebuilt GGML removes the fork, cmake and the diarization sidecar, and returns
the server to the architecture the original vibe project already used.

## What Changes

- Replace `transcribe.cpp` with a native Rust engine over the prebuilt GGML
  libraries. No C++ sources, no cmake and no engine fork remain.
- Curate ASR to six models: GigaAM v4 RNN-T (Russian and English, quality
  default), GigaAM v4 CTC (Russian and English, fast tier), GigaAM
  Multilingual v2 RNN-T (21 languages plus `auto`), Parakeet Ultra (25
  European languages, including Russian), Nemotron Labs Unified ASR 0.6B (25
  European languages, offline and 160 ms streaming) and Nemotron 3.5 ASR
  Streaming 0.6B (32 languages, streaming). GigaAM v3, Whisper, Qwen3,
  Parakeet TDT v3, the other Parakeet variants and every other ASR entry are
  removed from the bundled catalog. Qwen3-ASR and general audio LLMs such as
  GigaChat Audio/Omni stay research-only and are not added.
- Keep the catalog, model selection, quantization choice, provider metadata,
  comparison lab, custom URL downloads and the verified-download flow.
- Add three VAD choices — Silero v6.3, MarbleNet v2.0 and Nemotron-3 — with
  Nemotron-3 as the default, selected in a new support-model section on the
  models page. Nemotron-3 also remains the diarization model — the only one;
  the Sortformer v2.1 entry is retired with the C++ engine that was its only
  host — and now runs in-process instead of through `vibe-diarize-native`.
- Add NVIDIA TitaNet-Large as the speaker-identification model. There is no
  separate language-identification model: GigaAM Multilingual v2 carries its
  own `auto` slot.
- Keep the engine-contract guarantees the review remediation added — one-based
  speaker ids along the whole path and option-level rejection codes — as
  requirements of `asr-engines/native`.
- Comparison runs use the selected VAD model instead of the bundled one, the
  CLI options wording no longer names `transcribe-cpp`, and the local Windows
  server build needs only the Rust toolchain and the prebuilt GGML supply
  chain — no CMake, Ninja, C++ compiler or Vulkan SDK.
- Publish the new GGUFs under the `kisev` Hugging Face account and mirror
  Nemotron-3 there.
- Bundle ffmpeg 9.1 on Linux as on the other platforms.
- Remove the ASR Rust crate that no longer ships — `whisper-rs` — while
  `parakeet-rs` stays for Parakeet Ultra, `nemotron-rs` stays for the two
  Nemotron models, and the Silero-only `vad-rs` stays only for the Silero VAD
  option. Existing crates are refactored and improved, not revived as-is.
- Land the dependency refresh first; this change starts from that tree.

## Capabilities

### New Capabilities

- `asr-engines/native`: the native Rust engine host, its GGML backends, GGUF
  loading, model detection, capability reporting and unsupported-model errors.
- `asr-engines/gigaam`: the GigaAM v4 and GigaAM Multilingual v2 behavior:
  languages, dual-head output, streaming and per-model input windows.
- `asr-engines/parakeet`: the Parakeet Ultra behavior: languages, language
  detection, timestamps, batch-only inference and its input window.
- `asr-engines/nemotron`: the two Nemotron ASR models: 25 vs 32 languages,
  language detection, offline and streaming modes, and their input windows.

### Modified Capabilities

- `asr-engines/transcribe-cpp`: the capability is retired; its requirements
  move to the native engine and the GigaAM family, including the review
  remediation's two guarantees, which are re-specified in `asr-engines/native`.
- `model-capabilities`: GigaAM v4 RNN-T/CTC, Multilingual v2, Parakeet Ultra
  and the two Nemotron models replace the v3-only metadata scenarios.
- `model-catalog`: the ASR list becomes curated, the support-model section
  appears on the models page with the three VAD choices and the SD/SID
  entries, the auxiliary-model requirements are retired, and the catalog keeps
  its existing selection, quantization, provider, comparison and custom-URL
  behavior.
- `long-form-chunk-planning`: the input window is per model, VAD is a selected
  model with Nemotron-3 as default, and streaming bypasses chunk planning.
- `model-comparison`: comparison runs use the selected VAD model (Nemotron-3
  by default) instead of the bundled one.
- `transcription-cli`: the options wording no longer names `transcribe-cpp`;
  the expose-only-what-the-engine-honours rule stays.
- `local-builds`: the local Windows server build requires only the Rust
  toolchain and the prebuilt GGML supply chain.
- `upstream-sync`: the server engine is fork-owned; upstream sync covers the
  desktop and shared app surface only.

## Impact

- `server/Cargo.toml` and `Cargo.lock`, `engine.rs`, `diarization.rs`, engine
  tests, the cache schema, and the server build and release workflows.
- `server/crates/`: a new shared `asr-core` owns GGUF loading, the GGML
  runtime/backend, tensor and graph helpers, mel primitives, tokenizers,
  decoders, segments, streaming state and the common model traits.
  `gigaam-rs` returns and grows Zapformer v4 RNN-T/CTC and MLv2;
  `parakeet-rs` stays and gains Ultra; `nemotron-rs` stays and gains the two
  Nemotron models; `vad-rs` stays for Silero; new `marblenet-rs` and
  `titanet-rs`; `nemotron-diarize-rs` links in-process; `whisper-rs` and
  `vibe-diarize-native` are removed. Family crates keep only their graphs, and
  all kept code is refactored onto the shared core.
- Desktop catalog data, model URLs, docs generation, translations and the
  model/speaker settings.
- New GGUF repositories under `kisev`; the Nemotron-3 mirror.
- ffmpeg packaging moves to 9.1 on every platform.
