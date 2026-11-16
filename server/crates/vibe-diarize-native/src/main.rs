//! Native speaker engines: Nemotron-3-Diarization and TitaNet-Large embeddings.
//!
//! vibe-server runs this binary beside itself. The process boundary is what
//! keeps the two GGML builds apart — see the crate comment in Cargo.toml.
//!
//! Usage:
//!   vibe-diarize-native <diarize.gguf> <audio.wav>
//!     stdout is one JSON array of `{"start": seconds, "end": seconds,
//!     "speaker": 0-based}`.
//!   vibe-diarize-native --embed <embedding.gguf> <audio.wav> <segments.json> <excerpt_dir>
//!     stdout is one JSON array of `{"speaker", "embedding", "excerpt"}`; the
//!     segments file carries the diarized turns and the excerpts are written
//!     into the given directory.
//!
//! Any failure exits non-zero with a message on stderr.

mod embed;
mod wav;

use std::path::Path;
use std::process::ExitCode;

fn main() -> ExitCode {
    let mut args = std::env::args_os();
    let program = args
        .next()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_else(|| "vibe-diarize-native".into());
    let rest = args.collect::<Vec<_>>();
    let result = match rest.as_slice() {
        [flag, model, audio, segments, excerpt_dir] if flag == "--embed" => embed::run(model, audio, segments, excerpt_dir),
        [model, audio] => run(model, audio),
        _ => {
            eprintln!("usage: {program} <model.gguf> <audio.wav>");
            eprintln!("       {program} --embed <model.gguf> <audio.wav> <segments.json> <excerpt_dir>");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("vibe-diarize-native: {error:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(model_path: &std::ffi::OsStr, wav_path: &std::ffi::OsStr) -> anyhow::Result<()> {
    let samples = wav::read_wav(Path::new(wav_path))?;
    let mut diarizer = nemotron_diarize_rs::Diarizer::new(Path::new(model_path))?;
    let expected_rate = diarizer.sample_rate();
    if expected_rate != 16_000 {
        anyhow::bail!("the model expects {expected_rate} Hz audio; the server decodes 16 kHz");
    }
    let segments = diarizer.diarize_samples(&samples)?;
    // Hand-rolled: the array is flat and this tool deliberately carries no
    // serializer dependency for the diarization path.
    let mut stdout = String::from("[");
    for (index, segment) in segments.iter().enumerate() {
        if index > 0 {
            stdout.push(',');
        }
        stdout.push_str(&format!(
            "{{\"start\":{:.3},\"end\":{:.3},\"speaker\":{}}}",
            segment.start, segment.end, segment.speaker_id
        ));
    }
    stdout.push_str("]\n");
    use std::io::Write as _;
    std::io::stdout().write_all(stdout.as_bytes())?;
    Ok(())
}
