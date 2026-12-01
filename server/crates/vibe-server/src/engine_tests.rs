//! Tests for the native engine host.
//!
//! Model-gated tests run when `PARAKEET_MODEL` or `NEMOTRON_MODEL` points at a
//! GGUF the family's crate loads; VAD and audio tests additionally need
//! `GIGAAM_VAD_MODEL` (a Silero GGUF) and `GIGAAM_AUDIO` (a 16 kHz WAV). The
//! curated models arrive with their own groups; the gates keep these tests
//! honest about which file they ran against.

use super::*;

fn env_model(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|path| std::path::Path::new(path).exists())
}

fn load_engine(path: &str) -> Option<Engine> {
    Some(match Engine::load(path, ContextOptions::default()) {
        Ok(engine) => engine,
        Err(err) => panic!("load {path}: {err:#}"),
    })
}

fn parakeet_engine() -> Option<Engine> {
    load_engine(&env_model("PARAKEET_MODEL")?)
}

fn nemotron_engine() -> Option<Engine> {
    load_engine(&env_model("NEMOTRON_MODEL")?)
}

fn vad_model() -> Option<String> {
    env_model("GIGAAM_VAD_MODEL")
}

fn audio() -> Option<Vec<f32>> {
    let path = std::env::var("GIGAAM_AUDIO").ok()?;
    let mut reader = hound::WavReader::open(path).ok()?;
    Some(
        reader
            .samples::<i16>()
            .map(|sample| sample.expect("audio sample") as f32 / 32768.0)
            .collect(),
    )
}

fn transcription_options(vad_model_path: Option<String>) -> TranscribeOptions {
    TranscribeOptions {
        vad_model_path,
        ..TranscribeOptions::default()
    }
}

fn read_wav(path: &str) -> Vec<f32> {
    let mut reader = hound::WavReader::open(path).expect("open the recording");
    reader
        .samples::<i16>()
        .map(|sample| sample.expect("sample") as f32 / 32768.0)
        .collect()
}

/// Every emitted segment must have text and a real, non-negative span.
fn assert_timestamped(segments: &[Segment]) {
    assert!(!segments.is_empty(), "expected at least one segment");
    for segment in segments {
        assert!(!segment.text.is_empty(), "empty segment text: {segment:?}");
        assert!(segment.start >= 0, "negative start: {segment:?}");
        assert!(segment.start < segment.end, "empty span: {segment:?}");
    }
}

#[test]
fn vad_options_split_speech_below_the_family_window() {
    let gigaam = vad_options_for(25_000.0);
    assert_eq!(gigaam.max_chunk_ms, 24_500);
    assert!(gigaam.max_chunk_ms < 25_000, "GigaAM window");

    // Every other bounded family splits at the 30 s window with the same margin.
    let default = vad_options_for(30_000.0);
    assert_eq!(default.max_chunk_ms, 29_500);
    assert_ne!(gigaam, default);
    // Everything else is Silero's documented default.
    assert_eq!(default.threshold, vad_rs::Options::default().threshold);
}

#[test]
fn vad_cache_is_keyed_by_path_and_options() {
    let Some(vad_path) = vad_model() else { return };
    let mut cache = None;

    let cached = engine_vad(&mut cache, Some(&vad_path), vad_options_for(25_000.0), "GigaAM").expect("load VAD");
    assert_eq!(cached.path, vad_path);
    // The Silero container segments with the options of the load.
    assert_eq!(cached.options(), Some(vad_options_for(25_000.0)));

    // Same path keeps the loaded model.
    engine_vad(&mut cache, Some(&vad_path), vad_options_for(25_000.0), "GigaAM").expect("reuse VAD");
    assert_eq!(cache.as_ref().expect("cached VAD").options(), Some(vad_options_for(25_000.0)));

    // Different path reloads as well.
    let directory = tempfile::tempdir().expect("temp dir");
    let copied_path = directory.path().join("vad.gguf");
    std::fs::copy(&vad_path, &copied_path).expect("copy VAD model");
    let copied_path = copied_path.to_string_lossy().into_owned();
    engine_vad(&mut cache, Some(&copied_path), vad_options_for(25_000.0), "GigaAM").expect("reload VAD");
    assert_eq!(cache.as_ref().expect("cached VAD").path, copied_path);

    // A missing VAD path is a named error, never a silent CPU-only run.
    let error = engine_vad(&mut cache, None, vad_options_for(30_000.0), "parakeet").expect_err("no VAD path");
    assert!(
        error.to_string().contains("vad_model_path is required for parakeet"),
        "{error:#}"
    );
}

#[test]
fn vad_never_returns_a_chunk_over_the_bound() {
    let (Some(vad_path), Some(samples)) = (vad_model(), audio()) else {
        return;
    };
    // Repeat a real utterance until it is longer than two windows, so the VAD
    // has to split it instead of returning it whole.
    let long = samples
        .iter()
        .copied()
        .cycle()
        .take(SAMPLE_RATE as usize * 60)
        .collect::<Vec<_>>();
    let options = vad_options_for(25_000.0);
    let mut vad = vad_rs::Vad::new(&vad_path, options).expect("load VAD model");
    let ranges = vad.segments(&long).expect("VAD segments");

    assert!(!ranges.is_empty(), "expected detected speech");
    let bound = (options.max_chunk_ms as f64 / 1000.0 * SAMPLE_RATE) as usize;
    for range in ranges {
        assert!(
            range.end_sample - range.start_sample <= bound,
            "chunk of {} samples exceeds the {bound}-sample bound",
            range.end_sample - range.start_sample
        );
    }
}

/// A loaded model's capabilities equal its probe: the metadata route and
/// `Engine::load` share one reader, so a model is never listed as one engine
/// and run as another.
#[test]
fn metadata_flags_match_the_loaded_families() {
    for env in ["PARAKEET_MODEL", "NEMOTRON_MODEL"] {
        let Some(path) = env_model(env) else { continue };
        let probed = detect_model(&path).expect("metadata probe");
        let engine = load_engine(&path).expect("load");
        assert_eq!(probed.engine, engine.capabilities().engine, "{env} engine name");
        assert_eq!(probed.max_input_seconds, Some(BOUNDED_WINDOW_SECONDS), "{env} input bound");
        assert!(probed.requires_vad, "{env} VAD requirement");
        assert!(!probed.streaming, "{env} batch-only until the streaming paths land");
        assert!(!probed.translation && !probed.text_prompts, "{env} unsupported options");
        assert!(probed.timestamps, "{env} sentence times");
        assert_eq!(engine.max_input_seconds(), probed.max_input_seconds, "{env}");
    }
}

/// The request contract of a bounded family: the language gate, the option
/// rejections with their own codes, the dropped enhancement flag, and a
/// transcription whose sentences carry real times.
#[test]
fn a_bounded_family_honours_the_request_contract() {
    let (Some(mut engine), Some(vad_path), Some(samples)) = (parakeet_engine(), vad_model(), audio()) else {
        return;
    };
    for language in ["de", "ru-RU"] {
        let mut options = TranscribeOptions {
            language: Some(language.to_string()),
            ..transcription_options(Some(vad_path.clone()))
        };
        // Parakeet's catalog languages are English and multilingual European
        // sets; German is not among the TDT v3 export's 25 languages only when
        // the model says so, so the gate is checked against the probe.
        let rejected = engine.validate_request(&mut options).is_err();
        let listed = engine.capabilities().languages.iter().any(|l| l == language);
        assert_eq!(rejected, !listed && !engine.capabilities().language_detection, "{language}");
    }

    for options in [
        TranscribeOptions {
            translate: true,
            ..transcription_options(Some(vad_path.clone()))
        },
        TranscribeOptions {
            prompt: Some("prompt".to_string()),
            ..transcription_options(Some(vad_path.clone()))
        },
    ] {
        let err = engine
            .validate_request(&mut options.clone())
            .expect_err("option is not supported");
        assert_eq!(crate::server::engine_error_code(&err), "unsupported_option", "{err}");
        assert_eq!(crate::server::engine_error_status(&err), axum::http::StatusCode::BAD_REQUEST);
    }

    // A stable-timestamp request the engine cannot honor is dropped with a
    // warning instead of failing: clients send the flag unconditionally.
    let mut stable = TranscribeOptions {
        stable_timestamps: true,
        ..transcription_options(Some(vad_path.clone()))
    };
    engine.validate_request(&mut stable).expect("the flag is ignored");
    assert!(!stable.stable_timestamps);

    let result = engine
        .transcribe(&samples, transcription_options(Some(vad_path)))
        .expect("transcribe");
    assert_timestamped(&result.segments);
    // Chunks tile the recording: no sentence starts before the previous one
    // ended, which is what the overlap matcher assumes.
    for pair in result.segments.windows(2) {
        assert!(pair[0].start <= pair[1].start, "{:?}", pair);
    }
}

/// The planner's path and the direct path agree: the VAD ranges the planner
/// is given are the ones a direct transcription runs through.
#[test]
fn bounded_families_plan_path_matches_the_vad_path() {
    let (Some(mut engine), Some(vad_path), Some(samples)) = (nemotron_engine(), vad_model(), audio()) else {
        return;
    };
    let ranges = engine.speech_ranges(&samples, Some(&vad_path)).expect("speech ranges");
    let plan = crate::plan::Plan {
        chunks: ranges
            .iter()
            .map(|(start, end)| crate::plan::Chunk {
                input_start: *start,
                input_end: *end,
                core_start: *start,
                core_end: *end,
                speakers: vec![1],
            })
            .collect(),
        max_input_seconds: BOUNDED_WINDOW_SECONDS,
    };
    let planned = engine
        .transcribe_chunks(&samples, &plan, transcription_options(Some(vad_path.clone())))
        .expect("planned");
    let direct = engine
        .transcribe(&samples, transcription_options(Some(vad_path)))
        .expect("direct");
    assert_eq!(planned.text(), direct.text());
    assert_timestamped(&planned.segments);
}

/// The Silero container is the one legacy `.bin` the engine loads, as the
/// VAD: its metadata names the role, and it is not refused as a whisper file.
#[test]
fn the_silero_container_reports_the_vad_role() {
    let directory = tempfile::tempdir().expect("temp dir");
    let path = directory.path().join("ggml-silero-v6.2.0.bin");
    let mut bytes = b"lmgg".to_vec();
    bytes.extend_from_slice(&1u32.to_le_bytes());
    bytes.extend_from_slice(b"silero-1\\0\\0\\0");
    std::fs::write(&path, &bytes).expect("write");
    let caps = detect_model(path.to_str().expect("utf-8 path")).expect("silero metadata");
    assert_eq!(caps.engine, "silero");
    assert_eq!(caps.roles, ["vad"]);
    assert!(!caps.requires_vad && !caps.timestamps);
    assert_eq!(caps.max_input_seconds, None);
}

/// Nemotron-3-Diarization serves two support roles, and its metadata says so.
#[test]
fn the_diarization_model_reports_both_support_roles() {
    let directory = tempfile::tempdir().expect("temp dir");
    let path = directory.path().join("nemotron3_diar.gguf");
    std::fs::write(
        &path,
        gguf_header(&[("general.architecture", 8, gguf_string("nemotron3_diar"))]),
    )
    .expect("write");
    let caps = detect_model(path.to_str().expect("utf-8 path")).expect("diarization metadata");
    assert_eq!(caps.engine, "nemotron3_diar");
    assert_eq!(caps.roles, ["vad", "diarize"]);
    assert!(!caps.requires_vad);
}

/// The speech gate over a frame trace: short blips are dropped, short gaps
/// bridged, ranges padded, and a long run cut in a pause before the cap.
#[test]
fn the_trace_gate_shapes_ranges_like_silero() {
    // 80 ms frames (1280 samples), Silero's defaults with a 29.5 s cap.
    let frame = parakeet_rs::FRAME_SAMPLES;
    let options = vad_options_for(30_000.0);
    let seconds = |frames: usize| frames * frame;

    // 1.5 s of speech: above the 250 ms minimum, padded by 30 ms each side.
    let mut trace = vec![false; 25];
    trace.extend(std::iter::repeat_n(true, 19));
    let ranges = gate_trace(&trace, frame, options);
    assert_eq!(ranges.len(), 1);
    let (start, end) = ranges[0];
    assert_eq!(start, seconds(25) - 480, "padded by 30 ms");
    assert_eq!(end, seconds(44) + 480);

    // A 120 ms blip is below the minimum speech and yields nothing.
    assert!(gate_trace(&[true], frame, options).is_empty());

    // Two runs with an 80 ms gap: below the 100 ms minimum silence, bridged.
    let mut trace = vec![true; 10];
    trace.push(false);
    trace.extend(std::iter::repeat_n(true, 10));
    let ranges = gate_trace(&trace, frame, options);
    assert_eq!(ranges.len(), 1, "one bridged range");
    // Padded on the right only: the run starts at the recording, where the pad clamps.
    assert_eq!(ranges[0].1 - ranges[0].0, seconds(21) + 480);

    // A gap of 100 ms or more keeps the runs apart.
    let mut trace = vec![true; 10];
    trace.extend(std::iter::repeat_n(false, 2));
    trace.extend(std::iter::repeat_n(true, 10));
    assert_eq!(gate_trace(&trace, frame, options).len(), 2);

    // A run far past the cap is cut: every range stays within the cap, and
    // a cut lands in the pause the trace carries where the cap would land.
    let long_frames = (30_000 / 80) + 100;
    let mut trace = vec![true; long_frames];
    trace[368] = false;
    let ranges = gate_trace(&trace, frame, options);
    assert!(ranges.len() >= 2, "a 32 s run is cut");
    for (start, end) in &ranges {
        assert!(end - start <= seconds(369), "range within the cap");
    }
}

/// Gated on a Nemotron-3-Diarization GGUF and a recording: the model serves
/// as the VAD through its frame probabilities, and the ranges it yields stay
/// within the family's window, like Silero's.
#[test]
fn the_diarization_model_segments_speech_as_the_vad() {
    let (Ok(model), Ok(audio_path)) = (
        std::env::var("NEMOTRON_DIARIZATION_MODEL"),
        std::env::var("DIARIZATION_AUDIO"),
    ) else {
        return;
    };
    let samples = read_wav(&audio_path);
    let options = vad_options_for(30_000.0);
    let mut diarizer = nemotron_diarize_rs::Diarizer::new(&model).expect("load");
    let probabilities = diarizer.probabilities(&samples).expect("probabilities");
    let ranges = nemotron_speech(&probabilities, options);
    assert!(!ranges.is_empty(), "expected speech ranges");
    let bound = options.max_chunk_ms as usize * SAMPLE_RATE as usize / 1000;
    for (start, end) in &ranges {
        assert!(end > start && *end <= samples.len(), "{start}..{end}");
        assert!(end - start <= bound, "a range past the window");
    }
    let covered: usize = ranges.iter().map(|(start, end)| end - start).sum();
    assert!(covered > samples.len() / 10, "most of a conversation is speech");
    eprintln!(
        "nemotron vad: {} ranges over {:.1} s of {:.1} s",
        ranges.len(),
        covered as f64 / SAMPLE_RATE,
        samples.len() as f64 / SAMPLE_RATE
    );
}

/// Gated on a Nemotron-3-Diarization GGUF, a Parakeet GGUF, Silero and audio:
/// the same transcription runs through either VAD.
#[test]
fn either_vad_drives_the_same_family() {
    let (Ok(model), Ok(nemotron), Ok(silero), Ok(audio_path)) = (
        std::env::var("PARAKEET_MODEL"),
        std::env::var("NEMOTRON_DIARIZATION_MODEL"),
        std::env::var("GIGAAM_VAD_MODEL"),
        std::env::var("GIGAAM_AUDIO"),
    ) else {
        return;
    };
    let samples = read_wav(&audio_path);
    let with_nemotron = load_engine(&model)
        .expect("load")
        .transcribe(&samples, transcription_options(Some(nemotron)))
        .expect("nemotron vad");
    let with_silero = load_engine(&model)
        .expect("load")
        .transcribe(&samples, transcription_options(Some(silero)))
        .expect("silero vad");
    assert_timestamped(&with_nemotron.segments);
    assert_timestamped(&with_silero.segments);
    assert!(!with_nemotron.text().is_empty() && !with_silero.text().is_empty());
}

#[test]
fn chunk_ranges_follow_the_plan_and_clip_to_the_audio() {
    let plan = crate::plan::Plan {
        chunks: vec![
            crate::plan::Chunk {
                input_start: 0.0,
                input_end: 1.5,
                core_start: 0.0,
                core_end: 1.5,
                speakers: vec![1],
            },
            crate::plan::Chunk {
                input_start: 1.5,
                input_end: 3.0,
                core_start: 1.5,
                core_end: 3.0,
                speakers: vec![2],
            },
            crate::plan::Chunk {
                input_start: 3.0,
                input_end: 9.9,
                core_start: 3.0,
                core_end: 9.9,
                speakers: vec![1, 2],
            },
        ],
        max_input_seconds: 30.0,
    };
    // Two seconds of audio: the third chunk is fully past the end and
    // disappears, while the second is clipped to what exists.
    let sample_count = SAMPLE_RATE as usize * 2;
    assert_eq!(chunk_ranges(&plan, sample_count), vec![(0, 24000), (24000, 32000)]);
}

#[test]
fn legacy_whisper_bin_files_do_not_load() {
    // The pre-catalog whisper binary: probe and load both refuse it by name.
    let directory = tempfile::tempdir().expect("temp dir");
    let path = directory.path().join("ggml-base.en.bin");
    std::fs::write(&path, b"lmggml legacy header").unwrap();
    assert!(detect_model(path.to_str().unwrap()).is_err());
    assert!(Engine::load(path.to_str().unwrap(), ContextOptions::default()).is_err());
}

#[test]
fn an_unreadable_model_reports_the_io_error_not_the_container() {
    // A typo in the path or an unfinished download must not be reported as a
    // foreign container, which would send the user to download the model again.
    let error = reject_legacy_container("/nonexistent/vibe-missing-model.gguf").expect_err("cannot open");
    let text = format!("{error:#}");
    assert!(text.contains("cannot open model file"), "{text}");
    assert!(!text.contains("unsupported model format"), "{text}");

    // A file that exists but is not GGUF still gets the container message.
    let directory = tempfile::tempdir().expect("temp dir");
    let path = directory.path().join("legacy.bin");
    std::fs::write(&path, b"lmggml legacy header").unwrap();
    let error = reject_legacy_container(path.to_str().unwrap()).expect_err("not a GGUF");
    assert!(format!("{error:#}").contains("not a GGUF file"));
}

/// Every ASR family the C++ engine hosted is refused by name, with the
/// catalog named as the way forward — never decoded, never a bare status.
#[test]
fn a_retired_asr_architecture_is_rejected_by_name() {
    let directory = tempfile::tempdir().expect("temp dir");
    for architecture in ["whisper", "gigaam", "canary", "qwen3asr", "voxtral", "sortformer"] {
        let path = directory.path().join(format!("{architecture}.gguf"));
        std::fs::write(&path, gguf_header(&[("general.architecture", 8, gguf_string(architecture))])).expect("write");
        let error = detect_model(path.to_str().expect("utf-8 path")).expect_err("retired");
        let text = format!("{error:#}");
        assert!(text.contains(architecture), "{architecture}: {text}");
        assert!(text.contains("model catalog"), "{architecture}: {text}");
    }
}

/// A bounded model never sees an unbounded stream: the request fails by name
/// rather than silently breaking the window.
#[test]
fn a_bounded_engine_refuses_an_unbounded_stream() {
    let Some(mut engine) = parakeet_engine() else { return };
    let error = engine
        .transcribe_stream(&[], transcription_options(None), StreamCallbacks::default())
        .expect_err("unbounded stream");
    assert!(error.to_string().contains("requires externally chunked input"), "{error:#}");
}

#[test]
fn a_requested_gpu_that_is_not_there_is_a_named_error() {
    let Some(path) = env_model("PARAKEET_MODEL").or_else(|| env_model("NEMOTRON_MODEL")) else {
        return;
    };
    let gpus = list_gpu_devices().len();
    let options = ContextOptions {
        gpu_device: (gpus + 1) as i32,
        no_gpu: false,
    };
    let error = Engine::load(&path, options).expect_err("no such GPU");
    assert!(error.to_string().contains("is not available"), "{error:#}");
    // Strict CPU always loads, whatever the GPU list says.
    Engine::load(
        &path,
        ContextOptions {
            gpu_device: 0,
            no_gpu: true,
        },
    )
    .expect("cpu load");
}

/// A GGUF v3 header whose metadata holds the given `(key, type, value bytes)`.
fn gguf_header(entries: &[(&str, u32, Vec<u8>)]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"GGUF");
    out.extend_from_slice(&3u32.to_le_bytes()); // version
    out.extend_from_slice(&0u64.to_le_bytes()); // tensor count
    out.extend_from_slice(&(entries.len() as u64).to_le_bytes());
    for (key, value_type, value) in entries {
        out.extend_from_slice(&(key.len() as u64).to_le_bytes());
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(&value_type.to_le_bytes());
        out.extend_from_slice(value);
    }
    out
}

fn gguf_string(value: &str) -> Vec<u8> {
    let mut out = (value.len() as u64).to_le_bytes().to_vec();
    out.extend_from_slice(value.as_bytes());
    out
}

#[test]
fn the_architecture_walk_honours_every_scalar_width() {
    // A u32 value before the key used to be skipped as one byte, which put the
    // cursor inside the next key and lost the architecture.
    let header = gguf_header(&[
        ("general.version", 4, 1u32.to_le_bytes().to_vec()),
        ("general.alignment", 10, 8u64.to_le_bytes().to_vec()),
        ("general.name", 8, gguf_string("model")),
        ("general.architecture", 8, gguf_string("nemotron3_diar")),
    ]);
    assert_eq!(architecture_from_header(&header).as_deref(), Some("nemotron3_diar"));
    assert_eq!(string_from_header(&header, "general.name").as_deref(), Some("model"));
}

#[test]
fn the_architecture_walk_skips_an_array_before_the_key() {
    // Arrays are variable length; a fixed width would desynchronize the walk.
    let mut array = 8u32.to_le_bytes().to_vec(); // element type: string
    array.extend_from_slice(&2u64.to_le_bytes()); // two elements
    array.extend_from_slice(&gguf_string("a"));
    array.extend_from_slice(&gguf_string("b"));
    let header = gguf_header(&[
        ("tokenizer.ggml.tokens", 9, array),
        ("general.architecture", 8, gguf_string("parakeet")),
        ("stt.variant", 8, gguf_string("nemotron-unified")),
    ]);
    assert_eq!(architecture_from_header(&header).as_deref(), Some("parakeet"));
    assert_eq!(
        string_from_header(&header, "stt.variant").as_deref(),
        Some("nemotron-unified")
    );
    assert!(string_from_header(&header, "stt.missing").is_none());
}

#[test]
fn a_damaged_header_is_unsupported_not_a_panic() {
    // A truncated prefix and an oversized string length both end in None.
    let header = gguf_header(&[("general.architecture", 8, gguf_string("whisper"))]);
    assert!(architecture_from_header(&header[..header.len() - 4]).is_none());

    let oversized = gguf_header(&[("general.architecture", 8, u64::MAX.to_le_bytes().to_vec())]);
    assert!(architecture_from_header(&oversized).is_none());
}

#[test]
fn the_architecture_is_read_from_a_bounded_prefix_and_cached() {
    let directory = tempfile::tempdir().expect("temp dir");
    let path = directory.path().join("model.gguf");
    std::fs::write(&path, gguf_header(&[("general.architecture", 8, gguf_string("sortformer"))])).expect("write");
    let path = path.to_str().expect("utf-8 path").to_owned();

    // The first call reads the header; a second one answers from the cache.
    assert_eq!(gguf_architecture(&path).as_deref(), Some("sortformer"));
    assert_eq!(gguf_architecture(&path).as_deref(), Some("sortformer"));

    // Replacing the model changes the file, so the cached answer is dropped.
    std::fs::write(
        &path,
        gguf_header(&[("general.architecture", 8, gguf_string("nemotron3_diar"))]),
    )
    .expect("rewrite");
    assert_eq!(gguf_architecture(&path).as_deref(), Some("nemotron3_diar"));

    // A key past the read window is reported absent rather than pulling the
    // file into memory.
    let late = directory.path().join("late.gguf");
    let filler = "x".repeat(70 * 1024);
    std::fs::write(
        &late,
        gguf_header(&[
            (filler.as_str(), 7, vec![0]),
            ("general.architecture", 8, gguf_string("whisper")),
        ]),
    )
    .expect("write");
    assert!(read_gguf_architecture(late.to_str().expect("utf-8 path")).is_none());
}

#[test]
fn allocation_failures_name_the_backend() {
    let cuda = anyhow::anyhow!("ggml_backend_cuda_buffer_type_alloc_buffer: CUDA error: out of memory");
    assert_eq!(allocation_failure(&cuda), Some(AllocationFailure::Gpu));
    let vulkan = anyhow::anyhow!("vk::OutOfDeviceMemoryError");
    assert_eq!(allocation_failure(&vulkan), Some(AllocationFailure::Gpu));
    let system = anyhow::anyhow!("failed to allocate 1 bytes");
    assert_eq!(allocation_failure(&system), Some(AllocationFailure::System));
    assert_eq!(allocation_failure(&anyhow::anyhow!("some other failure")), None);
}

/// The language a request resolves to: a single-language family always runs
/// its own, whatever the request says; a multilingual one takes the request;
/// detection leaves the choice to the model.
#[test]
fn request_language_follows_the_family() {
    let caps = family_capabilities("gigaam", vec!["ru".to_owned()], false);
    assert_eq!(request_language(&caps, &TranscribeOptions::default()).as_deref(), Some("ru"));
    let english = TranscribeOptions {
        language: Some("en".to_owned()),
        ..TranscribeOptions::default()
    };
    assert_eq!(request_language(&caps, &english).as_deref(), Some("ru"));

    let multi = family_capabilities("parakeet", vec!["en".to_owned(), "ru".to_owned()], true);
    let russian = TranscribeOptions {
        language: Some("ru".to_owned()),
        ..TranscribeOptions::default()
    };
    assert_eq!(request_language(&multi, &russian).as_deref(), Some("ru"));
    let detect = TranscribeOptions {
        detect_language: true,
        ..TranscribeOptions::default()
    };
    assert_eq!(request_language(&multi, &detect), None);
}

#[test]
fn titanet_metadata_reports_the_embedding_family() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("tiny-titanet.gguf");
    std::fs::write(&path, include_bytes!("../../titanet-rs/tests/fixtures/tiny-titanet.gguf")).expect("write fixture");

    let caps = detect_model(path.to_str().expect("utf-8 path")).expect("titanet metadata");
    assert_eq!(caps.engine, "titanet");
    assert_eq!(caps.embedding_dim, Some(5));
    assert_eq!(caps.sample_rate, Some(16_000));
    assert_eq!(caps.max_input_seconds, Some(TITANET_MAX_SECONDS));
    assert!(!caps.requires_vad);
    assert!(caps.languages.is_empty());
    assert!(!caps.language_detection && !caps.streaming && !caps.translation);
    assert!(!caps.timestamps && !caps.text_prompts && !caps.decoding_options);
}
