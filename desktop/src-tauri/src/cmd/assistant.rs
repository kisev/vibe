//! The live assistant's CLI adapter.
//!
//! The frontend hands us an executable and an argument array; we spawn it directly (never through
//! a shell), write the prompt to stdin, and enforce a hard deadline. A hung tool is killed rather
//! than holding the recorder, and a cancel request from the frontend kills the child immediately.

use crate::error::CommandResult;
use eyre::{eyre, Context, Result};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

struct CliRun {
    child: Mutex<Option<Child>>,
    cancelled: AtomicBool,
}

fn runs() -> &'static Mutex<HashMap<String, Arc<CliRun>>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Arc<CliRun>>>> = OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register(id: &str, run: Arc<CliRun>) {
    if let Ok(mut map) = runs().lock() {
        map.insert(id.to_string(), run);
    }
}

fn unregister(id: &str) {
    if let Ok(mut map) = runs().lock() {
        map.remove(id);
    }
}

fn kill(run: &CliRun) {
    if let Ok(mut guard) = run.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn read_all<R: Read + Send + 'static>(mut reader: R) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = reader.read_to_string(&mut text);
        text
    })
}

/// Run one command to completion, or kill it at the deadline. Exposed for the unit tests.
fn run_cli(id: &str, command: &str, args: &[String], stdin: &str, timeout_ms: u64) -> Result<String> {
    let mut child = Command::new(command)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("could not start assistant CLI '{command}'"))?;

    // Drain both pipes on their own threads: a chatty tool must not block on a full pipe while
    // this thread is still waiting for it to exit.
    let stdout = child.stdout.take().map(read_all);
    let stderr = child.stderr.take().map(read_all);
    if let Some(mut input) = child.stdin.take() {
        input
            .write_all(stdin.as_bytes())
            .with_context(|| format!("could not send the prompt to assistant CLI '{command}'"))?;
        // Dropping the handle closes stdin, which is how a prompt-reading tool knows the end.
    }

    let run = Arc::new(CliRun {
        child: Mutex::new(Some(child)),
        cancelled: AtomicBool::new(false),
    });
    register(id, run.clone());

    let timeout = Duration::from_millis(timeout_ms.max(1));
    let started = Instant::now();
    let outcome = loop {
        if run.cancelled.load(Ordering::Relaxed) {
            kill(&run);
            break Err(eyre!("assistant CLI '{command}' was cancelled"));
        }
        let finished = {
            let mut guard = run
                .child
                .lock()
                .map_err(|_| eyre!("assistant CLI '{command}' state was poisoned"))?;
            match guard.as_mut() {
                Some(child) => child
                    .try_wait()
                    .with_context(|| format!("could not wait for assistant CLI '{command}'"))?,
                None => None,
            }
        };
        if let Some(status) = finished {
            let output = stdout.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
            let errors = stderr.map(|handle| handle.join().unwrap_or_default()).unwrap_or_default();
            break if status.success() {
                Ok(output)
            } else {
                let detail = errors.trim();
                Err(eyre!(
                    "assistant CLI '{command}' exited with {}{}",
                    status,
                    if detail.is_empty() {
                        String::new()
                    } else {
                        format!(": {detail}")
                    }
                ))
            };
        }
        if started.elapsed() >= timeout {
            kill(&run);
            break Err(eyre!(
                "assistant CLI '{command}' did not answer within {timeout_ms} ms and was stopped"
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    };

    unregister(id);
    outcome
}

#[tauri::command]
pub async fn run_assistant_cli(
    id: String,
    command: String,
    args: Vec<String>,
    stdin: String,
    timeout_ms: u64,
) -> CommandResult<String> {
    tokio::task::spawn_blocking(move || run_cli(&id, &command, &args, &stdin, timeout_ms))
        .await
        .map_err(|error| eyre!("assistant CLI task failed: {error}"))?
        .map_err(Into::into)
}

/// Kill a run by id. Called when the recording stops or the session is torn down.
#[tauri::command]
pub fn cancel_assistant_cli(id: String) {
    let run = runs().lock().ok().and_then(|map| map.get(&id).cloned());
    if let Some(run) = run {
        run.cancelled.store(true, Ordering::Relaxed);
        kill(&run);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn answers_with_stdout() {
        let output = run_cli("test-answers", "cat", &[], "hello from the prompt", 5_000).expect("cat should answer");
        assert_eq!(output, "hello from the prompt");
    }

    #[test]
    fn times_out_a_hanging_process() {
        let error = run_cli("test-hang", "sh", &args(&["-c", "sleep 30"]), "", 100).expect_err("the deadline should fire");
        assert!(error.to_string().contains("did not answer"));
    }

    #[test]
    fn reports_a_non_zero_exit_with_stderr() {
        let error =
            run_cli("test-fail", "sh", &args(&["-c", "echo boom >&2; exit 3"]), "", 5_000).expect_err("exit 3 is a failure");
        let message = error.to_string();
        assert!(message.contains("exited with"));
        assert!(message.contains("boom"));
    }

    #[test]
    fn a_cancel_kills_a_hanging_process() {
        let id = "test-cancel";
        let waiter = std::thread::spawn(move || run_cli(id, "sh", &args(&["-c", "sleep 30"]), "", 30_000));
        std::thread::sleep(Duration::from_millis(100));
        cancel_assistant_cli("test-cancel".to_string());
        let error = waiter.join().expect("waiter thread").expect_err("cancelled run should fail");
        assert!(error.to_string().contains("cancelled"));
    }
}
