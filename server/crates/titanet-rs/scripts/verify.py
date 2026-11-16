# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "gguf>=0.10.0", "onnxruntime"]
# ///
"""Verify an exported TitaNet GGUF against the ONNX reference on fixed audio.

    uv run scripts/verify.py --gguf titanet-large-Q8_0.gguf --onnx nemo_en_titanet_large.onnx audio/*.wav

Both sides get the same features (see `fbank` below, a byte-faithful port of
the kaldi-native-fbank configuration sherpa-onnx uses for NeMo models). The
check compares embeddings and, more importantly, the pairwise cosine scores
between clips: near-silent mel bins amplify tiny numeric differences, so raw
vectors move more than the scores used for matching.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

import gguf
import numpy as np
import onnxruntime as ort
from gguf import GGMLQuantizationType

SAMPLE_RATE = 16000
FRAME_LENGTH = 400
FRAME_SHIFT = 160
N_FFT = 512
NUM_MELS = 80
PREEMPH = 0.97
MEL_LOW = 0.0
MEL_HIGH = 7600.0

BLOCKS = [
    (80, 1024, 3, 1, False),
    (1024, 1024, 7, 3, True),
    (1024, 1024, 11, 3, True),
    (1024, 1024, 15, 3, True),
    (1024, 3072, 1, 1, False),
]


def read_wave(path: Path) -> np.ndarray:
    decoded = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(decoded, dtype=np.int16).astype(np.float32) / 32768.0


def slaney_mel(freq):
    freq = np.asarray(freq, dtype=np.float64)
    linear = freq / (200.0 / 3.0)
    log = 15.0 + np.log(np.maximum(freq, 1e-10) / 1000.0) / (np.log(6.4) / 27.0)
    return np.where(freq < 1000.0, linear, log)


def slaney_mel_inverse(mel):
    mel = np.asarray(mel, dtype=np.float64)
    return np.where(mel < 15.0, mel * (200.0 / 3.0), 1000.0 * np.exp((np.log(6.4) / 27.0) * (mel - 15.0)))


def mel_filterbank() -> np.ndarray:
    num_fft_bins = N_FFT // 2
    width = SAMPLE_RATE / N_FFT
    low, high = slaney_mel(MEL_LOW), slaney_mel(MEL_HIGH)
    delta = (high - low) / (NUM_MELS + 1)
    bank = np.zeros((NUM_MELS, num_fft_bins + 1), dtype=np.float32)
    for index in range(NUM_MELS):
        left = slaney_mel_inverse(low + index * delta)
        center = slaney_mel_inverse(low + (index + 1) * delta)
        right = slaney_mel_inverse(low + (index + 2) * delta)
        for i in range(num_fft_bins + 1):
            hz = width * i
            if left < hz < right:
                weight = (hz - left) / (center - left) if hz <= center else (right - hz) / (right - center)
                bank[index, i] = weight * 2.0 / (right - left)
    return bank


def fbank(samples: np.ndarray) -> np.ndarray:
    window = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(FRAME_LENGTH) / FRAME_LENGTH)
    num_frames = 1 + (len(samples) - FRAME_LENGTH) // FRAME_SHIFT
    frames = np.zeros((num_frames, N_FFT), dtype=np.float32)
    for frame in range(num_frames):
        chunk = samples[frame * FRAME_SHIFT : frame * FRAME_SHIFT + FRAME_LENGTH].copy()
        chunk[1:] -= PREEMPH * chunk[:-1]
        chunk[0] -= PREEMPH * chunk[0]
        frames[frame, :FRAME_LENGTH] = chunk * window
    spectrum = np.fft.rfft(frames, n=N_FFT, axis=1)
    power = (spectrum.real**2 + spectrum.imag**2).astype(np.float32)
    energies = power @ mel_filterbank().T
    raw = np.log(np.maximum(energies, np.finfo(np.float32).eps)).astype(np.float32)
    mean = raw.mean(axis=0)
    std = np.sqrt(((raw - mean) ** 2).mean(axis=0))
    return ((raw - mean) / (std + 1e-5)).astype(np.float32)


def load_gguf(path: Path) -> dict[str, np.ndarray]:
    reader = gguf.GGUFReader(str(path))
    out: dict[str, np.ndarray] = {}
    for tensor in reader.tensors:
        if tensor.tensor_type == GGMLQuantizationType.Q8_0:
            data = gguf.quants.dequantize(tensor.data, GGMLQuantizationType.Q8_0)
        else:
            data = np.asarray(tensor.data)
        out[tensor.name] = data.astype(np.float32)
    return out


def relu(x: np.ndarray) -> np.ndarray:
    return np.maximum(x, 0.0)


def sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-x))


def depthwise(x: np.ndarray, weight: np.ndarray) -> np.ndarray:
    # x: [C, T], weight: [K, C] (GGUF order: tap-major in GGML, [C, K] in numpy)
    kernel = weight.shape[0]
    channels, length = x.shape
    assert weight.shape[1] == channels
    pad = (kernel - 1) // 2
    padded = np.pad(x, ((0, 0), (pad, pad)))
    out = np.zeros_like(x)
    for tap in range(kernel):
        out += weight[tap][:, None] * padded[:, tap : tap + length]
    return out


def forward(features: np.ndarray, w: dict[str, np.ndarray]) -> np.ndarray:
    x = features.T.astype(np.float32)  # [80, T]
    for index, (in_channels, out_channels, kernel, repeats, residual) in enumerate(BLOCKS):
        current = x
        for repeat in range(repeats):
            current = depthwise(current, w[f"b.{index}.r.{repeat}.dw"])
            current = w[f"b.{index}.r.{repeat}.pw"] @ current + w[f"b.{index}.r.{repeat}.pw.bias"][:, None]
            if repeat < repeats - 1:
                current = relu(current)
        pooled = current.mean(axis=1)
        gate = sigmoid(w[f"b.{index}.se.w2"] @ relu(w[f"b.{index}.se.w1"] @ pooled))
        current = current * gate[:, None]
        if residual:
            current = current + w[f"b.{index}.res"] @ x + w[f"b.{index}.res.bias"][:, None]
        x = relu(current)

    mean = x.mean(axis=1)
    std = np.sqrt(((x - mean[:, None]) ** 2).mean(axis=1))
    length = x.shape[1]
    attn_in = np.concatenate([x, np.repeat(mean[:, None], length, axis=1), np.repeat(std[:, None], length, axis=1)], axis=0)
    attention = w["attn.conv0"] @ attn_in + w["attn.conv0.bias"][:, None]
    attention = relu(attention)
    attention = attention * w["attn.bn.scale"][:, None] + w["attn.bn.shift"][:, None]
    attention = np.tanh(attention)
    attention = w["attn.conv2"] @ attention + w["attn.conv2.bias"][:, None]
    attention = np.exp(attention - attention.max(axis=1, keepdims=True))
    alpha = attention / attention.sum(axis=1, keepdims=True)
    mu = (x * alpha).sum(axis=1)
    sg = np.sqrt(((x - mu[:, None]) ** 2 * alpha).sum(axis=1))
    pool = np.concatenate([mu, sg])[:, None]
    pool = pool * w["emb.bn.scale"][:, None] + w["emb.bn.shift"][:, None]
    return (w["emb.conv"] @ pool + w["emb.conv.bias"][:, None])[:, 0]


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b)))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--gguf", type=Path, required=True)
    parser.add_argument("--onnx", type=Path, required=True)
    parser.add_argument("--tolerance", type=float, default=0.01, help="max pairwise cosine difference")
    parser.add_argument("wavs", type=Path, nargs="+")
    args = parser.parse_args()

    weights = load_gguf(args.gguf)
    session = ort.InferenceSession(str(args.onnx), providers=["CPUExecutionProvider"])
    ours, theirs = [], []
    for wav in args.wavs:
        features = fbank(read_wave(wav))
        feeds = {
            "audio_signal": features.T[None].astype(np.float32),
            "length": np.array([features.shape[0]], dtype=np.int64),
        }
        theirs.append(session.run(["embs"], feeds)[0][0])
        ours.append(forward(features, weights))
        print(f"{wav.name:40s} T={features.shape[0]:5d} cos={cosine(ours[-1], theirs[-1]):.6f}")

    worst = 0.0
    for i in range(len(ours)):
        for j in range(i + 1, len(ours)):
            delta = abs(cosine(ours[i], ours[j]) - cosine(theirs[i], theirs[j]))
            worst = max(worst, delta)
    print(f"pairwise cosine: worst |gguf - onnx| = {worst:.6f} (tolerance {args.tolerance})")
    if worst > args.tolerance:
        raise SystemExit("export does not reproduce the reference scores")
    print("ok")


if __name__ == "__main__":
    main()
