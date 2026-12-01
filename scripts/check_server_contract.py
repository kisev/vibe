#!/usr/bin/env -S uv run
"""Check the built server's residency contract and diarization dispatch.

The script starts the server on an ephemeral loopback port and runs the two
checks that used to be done by hand:

* loading one model answers `loaded`, the same path and options again answers
  `resident`, and the same path on another GPU device answers `loaded`;
* a transcription of the fixture with each diarization model carries speaker
  turns (more than one distinct speaker) and non-empty text.

    uv run scripts/check_server_contract.py \
        --server /mnt/c/.../vibe-server.exe \
        --models 'C:\\Users\\me\\AppData\\Local\\github.com.thewh1teagle.vibe' \
        --fixture 'C:\\Users\\me\\vibe-build\\fixtures\\6_speakers.wav'

`--asr` and `--diarize` are optional; without them the ASR model is the first
`whisper*`, `gigaam*` or `parakeet*` GGUF in the models folder and the
diarization entries are every `nemotron-3-diarization*` and
`diar_streaming_sortformer*` GGUF there. A missing binary, models folder,
fixture or named model fails the run and names the input; nothing is skipped.

Windows paths (`C:\\...`) and their WSL mounts (`/mnt/c/...`) are accepted for
every argument. A `.exe` server started from Linux binds Windows' loopback,
which WSL cannot reach directly, so requests go through the Windows `curl.exe`
in that case (`--transport` overrides the choice for testing); otherwise the
standard library sends them. The server is always stopped in a `finally`.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

HOST = "127.0.0.1"
ASR_PATTERNS = ("whisper", "gigaam", "parakeet")
DIARIZE_PATTERNS = ("nemotron-3-diarization", "diar_streaming_sortformer")
READY_TIMEOUT_SECONDS = 60.0
HEALTH_TIMEOUT_SECONDS = 30.0
HTTP_TIMEOUT_SECONDS = 1800.0

WINDOWS_PATH = re.compile(r"([A-Za-z]):[\\/](.*)")
WSL_MOUNT = re.compile(r"/mnt/([A-Za-z])/(.*)")
BACKSLASH = "\\"


class CheckFailed(Exception):
    """A check or input that must stop the run."""

    def __init__(self, message: str, received: Any = None) -> None:
        super().__init__(message)
        self.message = message
        self.received = received


def fail(message: str, received: Any = None) -> None:
    raise CheckFailed(message, received)


# --- paths -----------------------------------------------------------------


def windows_to_local(value: str) -> Path:
    """`C:\\dir\\file` as the path this process can open (`/mnt/c/dir/file`)."""
    if os.name != "nt":
        match = WINDOWS_PATH.fullmatch(value)
        if match:
            return Path(f"/mnt/{match.group(1).lower()}/{match.group(2).replace(BACKSLASH, '/')}")
    return Path(value)


def local_to_server(value: Path | str, windows_server: bool) -> str:
    """The path string the server can open, given where the server runs."""
    text = str(value)
    if windows_server and os.name != "nt":
        match = WSL_MOUNT.fullmatch(text)
        if match:
            return f"{match.group(1).upper()}:\\{match.group(2).replace('/', BACKSLASH)}"
    return text


def file_name(value: str) -> str:
    return re.split(r"[\\/]", value)[-1]


def upload_file_name(value: str) -> str:
    """A multipart file name without the characters curl and MIME headers reserve."""
    cleaned = re.sub(r'[";\\\r\n]', "_", file_name(value))
    return cleaned or "audio.wav"


# --- inputs ----------------------------------------------------------------


def require_file(path: Path, what: str) -> Path:
    if not path.exists():
        fail(f"{what}: no such file: {path}")
    if not path.is_file():
        fail(f"{what}: not a file: {path}")
    return path


def require_dir(path: Path, what: str) -> Path:
    if not path.exists():
        fail(f"{what}: no such directory: {path}")
    if not path.is_dir():
        fail(f"{what}: not a directory: {path}")
    return path


def gguf_files(models_dir: Path) -> list[Path]:
    return sorted(
        path for path in models_dir.iterdir() if path.is_file() and path.suffix.lower() == ".gguf"
    )


def resolve_named_model(value: str, models_dir: Path, flag: str) -> Path:
    """An explicit model, either a path or a file name inside the models folder."""
    candidate = windows_to_local(value)
    if candidate.is_file():
        return candidate.resolve()
    looked = [str(candidate)]
    if not WINDOWS_PATH.fullmatch(value) and not candidate.is_absolute():
        inside = models_dir / value
        if inside.is_file():
            return inside.resolve()
        looked.append(str(inside))
    fail(f"{flag} {value!r}: no such model (looked at {' and '.join(looked)})")


def discover_asr(models_dir: Path) -> Path:
    files = gguf_files(models_dir)
    for pattern in ASR_PATTERNS:
        matches = [path for path in files if pattern in path.name.lower()]
        if matches:
            return matches[0]
    fail(
        f"--models {models_dir}: no ASR model found; expected a *.gguf named after one of "
        f"{', '.join(ASR_PATTERNS)} (found: {', '.join(path.name for path in files) or 'none'})"
    )


def discover_diarization(models_dir: Path) -> list[Path]:
    files = gguf_files(models_dir)
    found: list[Path] = []
    for pattern in DIARIZE_PATTERNS:
        found.extend(path for path in files if pattern in path.name.lower())
    if not found:
        fail(
            f"--models {models_dir}: no diarization model found; expected a *.gguf named after one of "
            f"{', '.join(DIARIZE_PATTERNS)} (found: {', '.join(path.name for path in files) or 'none'})"
        )
    return found


def dedupe(paths: list[Path]) -> list[Path]:
    seen: set[Path] = set()
    unique: list[Path] = []
    for path in paths:
        resolved = path.resolve()
        if resolved not in seen:
            seen.add(resolved)
            unique.append(resolved)
    return unique


# --- transport -------------------------------------------------------------

CURL_CANDIDATES = ("curl.exe", "/mnt/c/Windows/System32/curl.exe")


def find_windows_curl() -> str:
    for candidate in CURL_CANDIDATES:
        path = shutil.which(candidate) if not candidate.startswith("/") else candidate
        if path and Path(path).exists():
            return path
    fail(
        "Windows curl.exe not found; a .exe server launched from Linux binds Windows' loopback, "
        "so the checks need it on PATH or in C:\\Windows\\System32"
    )


class Transport:
    """HTTP over urllib, or over the Windows curl.exe for a .exe server in WSL."""

    def __init__(self, use_windows_curl: bool) -> None:
        self.kind = "windows-curl" if use_windows_curl else "urllib"
        self.curl = find_windows_curl() if use_windows_curl else None
        # A proxy must never intercept a loopback contract check.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(
        self,
        method: str,
        url: str,
        *,
        body: bytes | None = None,
        form: list[tuple[str, str]] | None = None,
        upload: tuple[str, str, bytes] | None = None,
        timeout: float,
    ) -> tuple[int, bytes]:
        if self.curl is not None:
            return self._curl(method, url, body, form, upload, timeout)
        return self._urllib(method, url, body, form, upload, timeout)

    def _curl(
        self,
        method: str,
        url: str,
        body: bytes | None,
        form: list[tuple[str, str]] | None,
        upload: tuple[str, str, bytes] | None,
        timeout: float,
    ) -> tuple[int, bytes]:
        command = [
            self.curl or "curl.exe",
            "-sS",
            "--noproxy",
            "*",
            "--max-time",
            str(max(1, int(timeout))),
            "-w",
            "\n%{http_code}",
            "-X",
            method,
        ]
        if body is not None:
            command += ["--data-binary", "@-", "-H", "Content-Type: application/json"]
        for name, value in form or []:
            command += ["-F", f"{name}={value}"]
        if upload is not None:
            field, filename, _ = upload
            command += ["-F", f"{field}=@-;filename={filename}"]
        command.append(url)
        payload = body if body is not None else (upload[2] if upload is not None else None)
        try:
            completed = subprocess.run(
                command,
                input=payload,
                capture_output=True,
                timeout=timeout + 30,
            )
        except OSError as err:
            fail(f"cannot run Windows curl.exe ({self.curl}): {err}")
        except subprocess.TimeoutExpired:
            fail(f"{method} {url}: curl.exe did not finish within {timeout:g}s")
        if completed.returncode != 0:
            stderr = completed.stderr.decode("utf-8", "replace").strip()
            fail(f"{method} {url}: curl.exe exited {completed.returncode}: {stderr}")
        raw = completed.stdout
        head, separator, status = raw.rpartition(b"\n")
        if not separator or not status.strip().isdigit():
            fail(f"{method} {url}: curl.exe printed no status code: {raw[:500]!r}")
        return int(status.strip()), head

    def _urllib(
        self,
        method: str,
        url: str,
        body: bytes | None,
        form: list[tuple[str, str]] | None,
        upload: tuple[str, str, bytes] | None,
        timeout: float,
    ) -> tuple[int, bytes]:
        headers: dict[str, str] = {}
        if body is not None:
            headers["Content-Type"] = "application/json"
        if form is not None or upload is not None:
            body, content_type = multipart_body(form or [], upload)
            headers["Content-Type"] = content_type
        request = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as err:
            return err.code, err.read()
        except (urllib.error.URLError, OSError) as err:
            fail(f"{method} {url}: {getattr(err, 'reason', err)}")


def multipart_body(
    form: list[tuple[str, str]], upload: tuple[str, str, bytes] | None
) -> tuple[bytes, str]:
    boundary = f"----vibe-contract-{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for name, value in form:
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode())
        chunks.append(value.encode())
        chunks.append(b"\r\n")
    if upload is not None:
        field, filename, content = upload
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(
            f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'.encode()
        )
        chunks.append(b"Content-Type: application/octet-stream\r\n\r\n")
        chunks.append(content)
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode())
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


# --- server process --------------------------------------------------------


class ServerProcess:
    def __init__(self, binary: Path) -> None:
        self.binary = binary
        self.stdout_lines: list[str] = []
        self.stderr_lines: list[str] = []
        self.ready: queue.Queue[dict[str, Any]] = queue.Queue()
        command = [str(binary), "serve", "--host", HOST, "--port", "0"]
        try:
            self.proc = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=1,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
        except OSError as err:
            fail(f"--server {binary}: cannot start the server: {err}")
        threading.Thread(
            target=self._pump, args=(self.proc.stdout, self.stdout_lines, True), daemon=True
        ).start()
        threading.Thread(
            target=self._pump, args=(self.proc.stderr, self.stderr_lines, False), daemon=True
        ).start()

    def _pump(
        self,
        stream: Any,
        sink: list[str],
        watch_ready: bool,
    ) -> None:
        if stream is None:
            return
        for raw in stream:
            line = raw.rstrip("\r\n")
            if not line:
                continue
            sink.append(line)
            if not watch_ready:
                continue
            try:
                payload = json.loads(line)
            except ValueError:
                continue
            if isinstance(payload, dict) and "port" in payload:
                self.ready.put(payload)

    def wait_ready(self, timeout: float = READY_TIMEOUT_SECONDS) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                fail(f"server did not print its ready line within {timeout:g}s\n{self.log_tail()}")
            try:
                payload = self.ready.get(timeout=min(remaining, 0.25))
            except queue.Empty:
                status = self.proc.poll()
                if status is not None:
                    fail(f"server exited with status {status} before it became ready\n{self.log_tail()}")
                continue
            port = payload.get("port")
            if payload.get("status") != "ready" or not isinstance(port, int) or not 0 < port < 65536:
                fail(f"server printed an unexpected ready line: {json.dumps(payload)}")
            return payload

    def log_tail(self, lines: int = 20) -> str:
        combined = [f"stdout: {line}" for line in self.stdout_lines[-lines:]]
        combined += [f"stderr: {line}" for line in self.stderr_lines[-lines:]]
        return "\n".join(combined) if combined else "(no server output)"

    def stop(self) -> None:
        if self.proc.poll() is not None:
            return
        if os.name == "nt":
            # The server may have started helpers of its own; kill the tree.
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(self.proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        else:
            # WSL forwards this to the Windows process for a .exe server.
            self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pass


# --- checks ----------------------------------------------------------------


def parse_json(method: str, url: str, status: int, raw: bytes) -> Any:
    text = raw.decode("utf-8", "replace")
    try:
        return json.loads(text)
    except ValueError:
        fail(f"{method} {url}: HTTP {status} with a non-JSON body: {text.strip()[:1000]}")


def request_json(
    transport: Transport, method: str, url: str, payload: Any, timeout: float
) -> tuple[int, Any]:
    status, raw = transport.request(
        method,
        url,
        body=json.dumps(payload).encode(),
        timeout=timeout,
    )
    return status, parse_json(method, url, status, raw)


def wait_health(transport: Transport, server: ServerProcess, base: str) -> None:
    deadline = time.monotonic() + HEALTH_TIMEOUT_SECONDS
    reason = "no attempt yet"
    while time.monotonic() < deadline:
        status = server.proc.poll()
        if status is not None:
            fail(f"server exited with status {status} before /health answered\n{server.log_tail()}")
        try:
            status_code, raw = transport.request("GET", f"{base}/health", timeout=5)
        except CheckFailed as err:
            reason = err.message
            time.sleep(0.2)
            continue
        if status_code == 200:
            data = parse_json("GET", f"{base}/health", status_code, raw)
            if isinstance(data, dict) and data.get("status") == "ok":
                return
            reason = f"unexpected /health body: {data!r}"
        else:
            reason = f"/health answered HTTP {status_code}: {raw.decode('utf-8', 'replace')}"
        time.sleep(0.2)
    fail(f"/health did not answer ok within {HEALTH_TIMEOUT_SECONDS:g}s: {reason}")


def check_residency(transport: Transport, base: str, model_path: str, timeout: float) -> None:
    same_request = {"path": model_path, "gpu_device": -1}
    other_device = {"path": model_path, "gpu_device": 0}
    cases = [
        ("loaded", same_request, "first load"),
        ("resident", same_request, "same path and options"),
        ("loaded", other_device, "different device"),
    ]
    for expected, payload, label in cases:
        status, data = request_json(transport, "POST", f"{base}/v1/models/load", payload, timeout)
        if status != 200:
            fail(f"model load ({label}) answered HTTP {status}", data)
        if not isinstance(data, dict):
            fail(f"model load ({label}) answered a non-object body", data)
        received = data.get("residency")
        if received != expected:
            fail(
                f"model load ({label}) for {file_name(model_path)}: "
                f"expected residency={expected!r}, received {received!r}",
                data,
            )
        if data.get("status") != "loaded":
            fail(f"model load ({label}): expected status='loaded', received {data.get('status')!r}", data)
        print(f"PASS residency: {expected} ({label}, gpu_device={payload['gpu_device']})")


def check_diarization(
    transport: Transport,
    base: str,
    fixture: Path,
    fixture_name: str,
    diarize_paths: list[str],
    timeout: float,
) -> None:
    content = fixture.read_bytes()
    for model_path in diarize_paths:
        name = file_name(model_path)
        status, raw = transport.request(
            "POST",
            f"{base}/v1/audio/transcriptions",
            form=[("response_format", "verbose_json"), ("diarize_model", model_path)],
            upload=("file", fixture_name, content),
            timeout=timeout,
        )
        data = parse_json("POST", f"{base}/v1/audio/transcriptions", status, raw)
        if status != 200:
            fail(f"diarization with {name} answered HTTP {status}", data)
        if not isinstance(data, dict):
            fail(f"diarization with {name} answered a non-object body", data)
        speakers: set[int] = set()
        for segment in data.get("segments") or []:
            if not isinstance(segment, dict):
                continue
            if isinstance(segment.get("speaker"), int):
                speakers.add(segment["speaker"])
            for speaker in segment.get("speakers") or []:
                if isinstance(speaker, int):
                    speakers.add(speaker)
        speakers.discard(0)
        text = data.get("text") if isinstance(data.get("text"), str) else ""
        if not text.strip():
            fail(f"diarization with {name}: the transcript text is empty", data)
        if len(speakers) < 2:
            fail(
                f"diarization with {name}: expected more than one speaker, "
                f"received {sorted(speakers) or 'none'}",
                data,
            )
        print(f"PASS diarization: {name} ({len(speakers)} speakers, {len(text.split())} words)")


# --- main ------------------------------------------------------------------


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Check the server's residency contract and diarization dispatch.",
    )
    parser.add_argument("--server", required=True, help="vibe-server binary (or .exe)")
    parser.add_argument("--models", required=True, help="folder holding the GGUF models")
    parser.add_argument("--fixture", required=True, help="audio file with several speakers")
    parser.add_argument(
        "--asr",
        help="ASR model path or file name; defaults to the first whisper/gigaam/parakeet GGUF",
    )
    parser.add_argument(
        "--diarize",
        action="append",
        default=[],
        help="diarization model path or file name; repeatable, defaults to every known entry",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=HTTP_TIMEOUT_SECONDS,
        help=f"seconds per model load or transcription (default {HTTP_TIMEOUT_SECONDS:g})",
    )
    parser.add_argument(
        "--transport",
        choices=("auto", "urllib", "windows-curl"),
        default="auto",
        help="how to reach the server; auto uses Windows curl.exe for a .exe started from Linux",
    )
    return parser.parse_args(argv)


def validate(args: argparse.Namespace) -> tuple[Path, Path, Path, Path, list[Path]]:
    server = require_file(windows_to_local(args.server), "--server")
    models_dir = require_dir(windows_to_local(args.models), "--models")
    fixture = require_file(windows_to_local(args.fixture), "--fixture")

    asr = (
        resolve_named_model(args.asr, models_dir, "--asr")
        if args.asr
        else discover_asr(models_dir)
    )
    if args.diarize:
        diarize = dedupe([resolve_named_model(value, models_dir, "--diarize") for value in args.diarize])
    else:
        diarize = dedupe(discover_diarization(models_dir))
    if not diarize:
        fail("--diarize: no diarization model given")
    return server, models_dir, fixture, asr, diarize


def choose_transport(server: Path, requested: str) -> Transport:
    windows_server = server.name.lower().endswith(".exe")
    if requested == "auto":
        use_windows_curl = os.name != "nt" and windows_server
    elif requested == "windows-curl":
        if os.name == "nt":
            fail("--transport windows-curl: this process is already on Windows; use urllib")
        use_windows_curl = True
    else:
        use_windows_curl = False
    return Transport(use_windows_curl)


def run(args: argparse.Namespace) -> None:
    server_path, _models_dir, fixture, asr, diarize = validate(args)
    windows_server = server_path.name.lower().endswith(".exe")
    transport = choose_transport(server_path, args.transport)
    asr_path = local_to_server(asr, windows_server)
    diarize_paths = [local_to_server(path, windows_server) for path in diarize]

    server = ServerProcess(server_path)
    try:
        ready = server.wait_ready()
        port = ready["port"]
        base = f"http://{HOST}:{port}"
        wait_health(transport, server, base)
        commit = str(ready.get("commit") or "")[:12]
        version = str(ready.get("version") or "unknown")
        print(
            f"PASS server: {version} at {commit or 'unknown'} on port {port} "
            f"({transport.kind}, asr={file_name(asr_path)})"
        )
        check_residency(transport, base, asr_path, args.timeout)
        check_diarization(
            transport,
            base,
            fixture,
            upload_file_name(str(fixture)),
            diarize_paths,
            args.timeout,
        )
    except CheckFailed:
        print(f"--- server output ---\n{server.log_tail()}", file=sys.stderr)
        raise
    finally:
        server.stop()


def main(argv: list[str]) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        # Keep PASS lines in order with the failure detail when output is piped.
        sys.stdout.reconfigure(line_buffering=True)
    args = parse_args(argv)
    try:
        run(args)
    except CheckFailed as err:
        print(f"FAIL: {err.message}", file=sys.stderr)
        if err.received is not None:
            received = err.received
            if not isinstance(received, str):
                received = json.dumps(received, indent=2)
            print(f"received:\n{received}", file=sys.stderr)
        return 1
    print("PASS server contract")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
