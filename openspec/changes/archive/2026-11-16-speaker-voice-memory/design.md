# Design

## Context

Diarization runs NVIDIA Nemotron-3-Diarization through `server/crates/nemotron-diarize-rs`: an end-to-end speaker head that outputs per-frame speaker probabilities and derives segments with a zero-based `speaker` index. Its speaker cache and hidden states are per-recording slots — the model has no verification objective and no stable identity across recordings, so those vectors cannot serve as a voice fingerprint.

The server has no ONNX runtime: every engine (whisper, parakeet, gigaam, nemotron, vad) is a native ggml implementation in its own crate. Any new model therefore arrives as GGUF plus a native inference crate, not as a runtime dependency. See `proposal.md` for motivation and `specs/speaker-voice-memory/spec.md` for the behavior contract.

Speaker names today are per transcript: `SpeakerNames` in `desktop/src/lib/transcripts-store.ts` maps a zero-based speaker index to a name, edited through the `SpeakerLabel` popover, and used by the transcript renderer and every export. Nothing survives the transcript.

## Goals / Non-Goals

**Goals:**

- A cross-recording identity signal that is computed once per diarized speaker and costs no extra audio decode.
- Profiles that are inspectable, editable, and deletable, with no hidden state.
- Conservative defaults: a wrong name is more damaging than an unnamed speaker.

**Non-Goals:**

- Real-time recognition while recording (matching runs when the transcript is ready).
- Retroactively relabeling existing transcripts.
- Cloud voice services, profile sync, or sharing (permanent privacy stance).
- Speaker identification without diarization.
- Changing the transcript file format beyond additive fields.

## Decisions

- **A dedicated speaker-embedding model, not Nemotron's internal state.** Reusing the diarization model's cache embeddings was considered and rejected: they are per-recording slots optimized for clustering within one audio, so their cosine distance across recordings is not calibrated and would produce confident nonsense. The alternative is a small verification model (WeSpeaker ResNet34-LM, CAM++, or ECAPA-TDNN class) exported to GGUF and implemented natively, following the parakeet/nemotron crate pattern. Selection criteria: multilingual accuracy, ≤ ~100 MB at q8, permissive license, simple CNN/ResNet graph. The exact checkpoint is an open question; the crate contract is not.

- **The first model is NVIDIA TitaNet-Large (resolved).** Nine families were evaluated against the criteria; TitaNet-Large and 3D-Speaker CAM++ zh/en separated Russian speakers cleanly on a CC-BY-4.0 Russian LibriSpeech set (7 speakers, 45 clips, 112 cross-session same-speaker pairs, 858 different-speaker pairs: EER 0.00% for both), while WeSpeaker ResNet34-LM reached 5.89% and WeSpeaker CAM++-LM 41.64%. TitaNet-Large wins on graph simplicity against CAM++ (380 ONNX nodes and 28 convolutions versus 3102 nodes and 225 convolutions), on license (CC-BY-4.0 with attribution), and on training breadth (VoxCeleb, Fisher, Switchboard, LibriSpeech, NIST SRE). Its 192-dimensional vector keeps the Q8 export well under budget. The Russian set is read audiobook speech, so the real-meeting calibration (8.1) still decides the shipped thresholds. VoxBlink2-trained models are the only ones trained on Russian, but their CC-BY-NC-SA license rules them out.

- **Embedding models are a selectable catalog list.** Voice memory is not tied to one checkpoint: the catalog carries several entries with the embedding role, the speaker-separation settings select the active one (name, size, installed state, download, reveal), and calibration knots are stored per model, so a new checkpoint can be added without rebuilding the feature. The first entry ships alone; CAM++ can follow as a second choice.

- **Verification is score-based, with a documented tolerance.** Near-silent mel bins make raw embeddings sensitive to last-bit differences, but the pairwise cosine scores used for matching are stable. `scripts/verify.py` compares the exported GGUF's forward against the ONNX reference on fixed audio: F16 reproduces the reference with a worst pairwise cosine deviation of 0.0003 (tolerance 0.01), Q8_0 with 0.005 (documented Q8 tolerance 0.02). The native crate reproduces the same-speaker scores within 0.005 of the reference (its fbank runs in f64, the Python reference in f32). The shipped file is F16 (44.5 MB); Q8_0 (24 MB) is nearly as faithful after the depthwise layout fix and remains an option if download size ever matters more than score fidelity.

- **The hosted artifact is pinned end to end.** The GGUF lives at `kisev/nvidia-titanet-large-speaker-embedding-gguf` revision `388c45bdbdcf67b4603327fd25f02980a245ad62` (public, CC-BY-4.0, NVIDIA attribution in README/LICENSE/NOTICE). `catalog-vibe.json` carries the F16 file (44,486,752 bytes, SHA-256 `b3927529…`) and the Q8_0 alternative under an `embedding` role. A fresh download through the catalog URL matched both size and hash, and a 1 MB truncation of the same file (still carrying the GGUF magic) was rejected by the size gate before hashing — the pinning is what catches a truncated but otherwise well-formed file.

- **Calibration benchmark on the shipped engine.** `plans/speaker-calibration/speaker-calibration_001.py` embeds labelled clips through the same helper and GGUF the app uses. On the Russian LibriSpeech set (7 readers, 132 same-speaker pairs, 858 different pairs): EER 0.00% at cosine 0.539; the 75 and 100 bands held 124 same-speaker pairs and zero different pairs, the 50 band was mixed (8/16), and the 0/25 bands held 842 different pairs and no same-speaker pair. At the shipped thresholds that is 1.9% false accepts at 50 and 6.1% of same-speaker pairs not auto-named at 75. This is clean read speech; the final knots are confirmed on real recordings with the same script (8.1) before archiving.

- **Real-recording check (8.1, Russian recordings).** Three labelled Russian recordings (8 speaker slots) give 4 same-speaker pairs and 24 different-speaker pairs from the transcripts' stored embeddings. Cross-recording same-speaker pairs score 0.72, 0.777 and 0.877 — confidence 86–97, auto-named; a same-recording duplicate slot of one person scores 0.54 — confidence 59, confirmation band. Different-speaker pairs score 0.141–0.617 (median 0.25); the worst is confidence 74.6, a hair under `autoNameAt`, and 4 of 24 land in the confirmation band with none above 75. So at the shipped thresholds every cross-recording match auto-names, the duplicate slot asks, and no different-speaker pair auto-names. The sample is small and read from only three recordings, but it confirms the shipped thresholds on real speech rather than read benchmarks; English recordings are not required for this change, and continued use will add pairs that can refine the knots later.

- **Embeddings are computed server-side during the diarized pass.** The transcription request gains an optional `embedding_model` path, and the response gains an additive `speaker_embeddings` map (`speaker index → vector`). The server already holds decoded audio when diarizing, so this costs one forward pass over the speaker's speech regions and no second decode. Alternatives considered: a separate `/v1/embeddings` endpoint (second audio decode, extra round trip, more latency) and desktop-side extraction (the desktop has no DSP/ggml stack and would duplicate decoding).

- **One vector per speaker per recording.** For each speaker, take the longest speech runs up to a fixed budget (e.g. up to 30 s of audio total, segments shorter than ~0.5 s skipped), L2-normalize each window embedding, and average then re-normalize. A profile stores each recording's vector as a separate sample (bounded, e.g. newest 20 with a duration-size heuristic) rather than a single centroid, so varied conditions stay represented; the match score is the maximum cosine over samples.

- **Confidence is a calibrated percentage, not raw cosine.** Similarity scores are mapped through a monotonic calibration curve (piecewise-linear knots fitted on labelled recordings, per embedding model) into a 0–100 confidence shown in 25-point bands. The bands are what the user reasons about; the calibration is what makes them comparable across models and environments. A runner-up margin still gates automatic naming: the best profile must beat the second candidate by a fixed margin (initially 10 points) or the speaker drops into the confirmation band.

- **Two user-configurable thresholds, applied in one place.** `autoNameAt` (default 75) and `askAt` (default 50) live in settings and are read when a transcript is opened, not baked into profiles. At or above `autoNameAt` the match fills the name automatically and is marked as recognized; between the thresholds it fills the name marked unconfirmed; below `askAt` no profile name is applied and the speaker enters the "could not determine" state. A name the user typed always wins; changing a name never rewrites the profile unless "remember this voice" is chosen.

- **The speaker list is the transcript's front door.** A speakers panel in the transcript view lists every diarized voice with its current name or undetermined state, its confidence band, the candidate profiles, a play button for its excerpt, and actions to accept, rename, pick another profile, or reject. The panel is available for every transcript, including ones transcribed before the model existed (they simply show undetermined). Settings gets its own dedicated voice-profiles section (a top-level settings section, not a subpage) for rename/merge/delete and for the two thresholds.

- **Excerpts are cut once, played one at a time.** For each speaker the server records the longest contiguous speech run, capped at 15 s, as a temporary wav next to the transcript work area; the panel plays it through one shared audio element, so starting another excerpt stops the current one and the stop action releases it. Files are cleaned with the other transcription temporaries; no audio is added to the profile store.

- **Profiles live in one versioned local file.** `speaker-profiles.json` in the app config directory: schema version, and per profile `{id, name, createdAt, updatedAt, samples: [{embedding, dims, recordedAt}]}`. Embeddings are stored base64-encoded little-endian f32; writes are atomic (temp file + rename). Audio is never stored. Deleting a profile deletes its samples; merging moves the loser's samples into the survivor.

- **Naming is the creation gesture.** Naming a speaker in the transcript popover or the speakers panel offers "Remember this voice" (on by default); confirming a match links the speaker to the existing profile instead of creating one.

- **Remembering is a visible, separate step, and a split voice can be folded.** A matched name comes from a profile but never writes to it, so the row labels the action "Add to profile" and, once the sample is saved, reports that the voice is in the profile and stops offering the action. Two slots matched to the same profile read as one person split by diarization: the later row offers "Merge with …", which relabels its segments to the survivor, keeps the stronger memory entry and a user-typed name, and drops the folded embedding and excerpt. A user-typed name shows no confidence or candidates, because the match it replaced was not applied.

- **Matching runs after the transcript, on the desktop.** The desktop owns profiles (no server state), so the server stays stateless: it returns vectors, the desktop decides who they are. This also keeps the privacy boundary in one place.

## Risks / Trade-offs

- [Voice embeddings are biometric data] → Local file only, never logged or transmitted, deletion removes samples, privacy documentation states the storage location; no audio retained.
- [False positives label the wrong person in a meeting] → Two thresholds plus a runner-up margin, automatic labeling only for confirmed profiles, every applied name is an ordinary editable speaker name.
- [Diarization splits one person into two slots in one recording] → Both slots may match the same profile and both receive the name; the profile UI's merge handles duplicates across recordings; no attempt to force one slot.
- [Cross-language and far-field accuracy is unknown] → Calibration task on real recordings before fixing thresholds; vectors from short/noisy speakers are below the minimum-duration budget and simply produce no match.
- [A new native model is significant work] → Ship the engine behind the absent-model degradation path: voice memory is off until the model is installed, so the rest of the change is shippable independently.
- [Model checkpoint licensing or conversion trouble] → Selection criteria include license and graph simplicity; the crate contract isolates the checkpoint choice.
- [Profile file growth] → Per-profile sample cap with oldest-removed policy; base64 f32 keeps 512-dim vectors ≈ 2.7 KB each.

## Acceptance findings

- **A dense meeting exposed a planner edge.** With many speakers, diarization can leave a short speech sliver uncovered between two turns; the neighbour midpoints clamp the padding nearly shut and the planner emitted an input shorter than one analysis frame (20.9 ms in the reproduced case). GigaAM's mel front end rejects that as an invalid argument, which surfaced as `inference failed` after diarization. `Settings::min_input_seconds` (0.1 s) now widens such an input around its core (overlap is harmless; the core keeps the timestamps), and a deterministic property test over random dense diarization pins the invariant. The two-speaker acceptance recording never produced such a sliver, which is why it passed.
- **The live panel showed its rough edges at once.** A many-speaker recording had one person split into two rows that both matched the same profile, while every matched row still offered "Remember this voice" and user-typed names carried the confidence of a match that was not applied. The panel now labels the action as adding to the profile (and reports when the voice is already there), offers an in-transcript merge for two slots that matched one profile, and hides confidence and candidates for names the user typed (tasks 4.5 and 4.6).

## Migration Plan

1. Additive server fields and the optional option; existing clients and CLI ignore them.
1. Desktop creates the profiles file on first use; a missing or unreadable file means "no profiles", never a transcription failure.
1. Existing transcripts keep their stored names; no backfill.
1. Rollback: removing the app version leaves the profiles file untouched and harmless; matching simply stops.

## Open Questions

- Exact thresholds after calibration (0.75/0.50 are starting points; the margin stays regardless).
- Whether to add 3D-Speaker CAM++ as the second selectable embedding model now or after the first calibration round.
- Whether the profiles section stays a top-level settings section once the list grows.
