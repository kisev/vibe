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
- Curate ASR to three models: GigaAM v4 RNN-T (Russian and English), GigaAM
  Multilingual v2 RNN-T (21 languages plus `auto`), and Parakeet Ultra (25
  European languages, including Russian). GigaAM v3, CTC, Whisper, Nemotron
  ASR, Qwen3 and every other ASR entry are removed from the bundled catalog;
  Parakeet TDT v3 stays out because Ultra dominates it at the same size.
- Keep the catalog, model selection, quantization choice, provider metadata,
  comparison lab, custom URL downloads and the verified-download flow.
- Add three VAD choices — Silero v6.3, MarbleNet v2.0 and Nemotron-3 — with
  Nemotron-3 as the default. Nemotron-3 also remains the diarization model and
  now runs in-process instead of through `vibe-diarize-native`.
- Add NVIDIA TitaNet-Large as the speaker-identification model. There is no
  separate language-identification model: GigaAM Multilingual v2 carries its
  own `auto` slot.
- Publish the new GGUFs under the `kisev` Hugging Face account and mirror
  Nemotron-3 there.
- Bundle ffmpeg 9.1 on Linux as on the other platforms.
- Remove the ASR Rust crates that no longer ship — `whisper-rs`,
  `nemotron-rs` — while `parakeet-rs` stays for Parakeet Ultra, and the
  Silero-only `vad-rs` stays only for the Silero VAD option.
- Land the dependency refresh first; this change starts from that tree.

## Capabilities

### New Capabilities

- `asr-engines/native`: the native Rust engine host, its GGML backends, GGUF
  loading, model detection, capability reporting and unsupported-model errors.
- `asr-engines/gigaam`: the GigaAM v4 and GigaAM Multilingual v2 behavior:
  languages, dual-head output, streaming and per-model input windows.
- `asr-engines/parakeet`: the Parakeet Ultra behavior: languages, language
  detection, timestamps, batch-only inference and its input window.

### Modified Capabilities

- `asr-engines/transcribe-cpp`: the capability is retired; its requirements
  move to the native engine and the GigaAM family.
- `model-capabilities`: GigaAM v4, Multilingual v2 and Parakeet Ultra metadata
  and language gating replace the v3-only scenarios.
- `model-catalog`: the ASR list becomes curated, the three VAD choices and the
  SD/SID entries become selectable, and the catalog keeps its existing
  selection, quantization, provider, comparison and custom-URL behavior.
- `long-form-chunk-planning`: the input window is per model, VAD is a selected
  model with Nemotron-3 as default, and streaming bypasses chunk planning.
- `upstream-sync`: the server engine is fork-owned; upstream sync covers the
  desktop and shared app surface only.

## Impact

- `server/Cargo.toml` and `Cargo.lock`, `engine.rs`, `diarization.rs`, engine
  tests, the cache schema, and the server build and release workflows.
- `server/crates/`: `gigaam-rs` returns and grows Zapformer v4/MLv2;
  `parakeet-rs` stays and gains Ultra; `vad-rs` stays for Silero; new
  `marblenet-rs` and `titanet-rs`; `nemotron-diarize-rs` links in-process;
  `whisper-rs`, `nemotron-rs` and `vibe-diarize-native` are removed.
- Desktop catalog data, model URLs, docs generation, translations and the
  model/speaker settings.
- New GGUF repositories under `kisev`; the Nemotron-3 mirror.
- ffmpeg packaging moves to 9.1 on every platform.
