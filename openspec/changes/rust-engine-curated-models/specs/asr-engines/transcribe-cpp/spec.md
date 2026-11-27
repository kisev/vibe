# Spec Delta

## REMOVED Requirements

### Requirement: Supported families

**Reason**: The C++ engine is retired; only the six curated native models remain, and the native engine owns supported-family detection.

**Migration**: Use `asr-engines/native` and `asr-engines/gigaam`.

### Requirement: Capability reporting per family

**Reason**: The C++ capability surface is replaced by the native engine's model metadata.

**Migration**: Use `asr-engines/native` and `model-capabilities`.

### Requirement: Streaming families stream incrementally

**Reason**: Streaming is now a property of the two GigaAM models, not of a multi-family C++ engine.

**Migration**: Use `asr-engines/gigaam`.

### Requirement: Long-form bounds carry over

**Reason**: The native engine reports each model's own window instead of a family table inherited from the C++ engine.

**Migration**: Use `asr-engines/gigaam` and `long-form-chunk-planning`.

### Requirement: Legacy whisper binaries name their replacement

**Reason**: Whisper is no longer a supported ASR family.

**Migration**: The GGUF-only and unsupported-model requirements in `asr-engines/native` name the replacement.

### Requirement: GPU backends per platform

**Reason**: The native engine keeps the same prebuilt Vulkan and Metal backends without the C++ build.

**Migration**: Use `asr-engines/native`.

### Requirement: Unsupported enhancement flags degrade gracefully

**Reason**: The C++ engine's flag-dropping behavior is replaced by the native request validation and capability gating.

**Migration**: Use `model-capabilities` and `asr-engines/native`.

### Requirement: Speaker ids are one-based along the whole path

**Reason**: The C++ engine is retired; the guarantee moves to the native engine's diarization contract unchanged.

**Migration**: Use `asr-engines/native` — the re-specified "Speaker ids are one-based along the whole path".

### Requirement: An unsupported option carries its own error code

**Reason**: The C++ engine is retired; the guarantee moves to the native engine's request validation unchanged.

**Migration**: Use `asr-engines/native` — the re-specified "An unsupported option carries its own error code".
