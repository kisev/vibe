//! cargo run --release -p titanet-rs --example embed -- <model.gguf> <audio.wav>
//!
//! Prints the L2-normalized embedding as JSON.
//!
//! RUST_LOG=titanet_rs=debug shows per-stage timings.

fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let mut args = std::env::args().skip(1);
    let model = args.next().ok_or("usage: embed <model.gguf> <audio.wav>")?;
    let wav = args.next().ok_or("usage: embed <model.gguf> <audio.wav>")?;

    let mut embedder = titanet_rs::Embedder::new(model)?;
    let embedding = embedder.embed(wav)?;
    let json = embedding.iter().map(|value| value.to_string()).collect::<Vec<_>>().join(",");
    println!("[{json}]");
    Ok(())
}
