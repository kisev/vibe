# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "gguf>=0.10.0"]
# ///
"""Build the tiny TitaNet GGUF fixture and its reference embedding.

The geometry is arbitrary but exercises every path: two repeats without a
residual, a residual block, squeeze-excite with a different width, attentive
pooling, and the embedding layer. All weights are random but seeded; the
expected vector comes from the same numpy forward `scripts/verify.py` uses for
the real model, so it is independent of the Rust implementation.

    uv run scripts/make_fixture.py
"""

from __future__ import annotations

import json
from pathlib import Path

import gguf
import numpy as np

FEAT_DIM = 6
EMBED_DIM = 5
ATTENTION = 4
SE_REDUCTION = 2
FRAMES = 12
BLOCKS = [
    (FEAT_DIM, 8, 3, 2, False),
    (8, 8, 3, 1, True),
    (8, 10, 5, 1, False),
]


def forward(features: np.ndarray, weights: dict[str, np.ndarray], frames: int) -> np.ndarray:
    x = features.T.astype(np.float32)
    for index, (in_channels, out_channels, kernel, repeats, residual) in enumerate(BLOCKS):
        current = x
        for repeat in range(repeats):
            dw = weights[f"b.{index}.r.{repeat}.dw"]  # [K, C]
            padded = np.pad(current, ((0, 0), (kernel // 2, kernel // 2)))
            conv = np.zeros_like(current)
            for tap in range(kernel):
                conv += dw[tap][:, None] * padded[:, tap : tap + frames]
            current = weights[f"b.{index}.r.{repeat}.pw"] @ conv
            current += weights[f"b.{index}.r.{repeat}.pw.bias"][:, None]
            if repeat + 1 < repeats:
                current = np.maximum(current, 0.0)
        mean = current.mean(axis=1)
        gate = 1.0 / (1.0 + np.exp(-(weights[f"b.{index}.se.w2"] @ np.maximum(weights[f"b.{index}.se.w1"] @ mean, 0.0))))
        current = current * gate[:, None]
        if residual:
            current = current + weights[f"b.{index}.res"] @ x + weights[f"b.{index}.res.bias"][:, None]
        x = np.maximum(current, 0.0)

    mean = x.mean(axis=1)
    std = np.sqrt(((x - mean[:, None]) ** 2).mean(axis=1))
    attn_in = np.concatenate(
        [x, np.repeat(mean[:, None], frames, axis=1), np.repeat(std[:, None], frames, axis=1)], axis=0
    )
    attention = weights["attn.conv0"] @ attn_in + weights["attn.conv0.bias"][:, None]
    attention = np.maximum(attention, 0.0)
    attention = attention * weights["attn.bn.scale"][:, None] + weights["attn.bn.shift"][:, None]
    attention = np.tanh(attention)
    attention = weights["attn.conv2"] @ attention + weights["attn.conv2.bias"][:, None]
    attention = np.exp(attention - attention.max(axis=1, keepdims=True))
    alpha = attention / attention.sum(axis=1, keepdims=True)
    mu = (x * alpha).sum(axis=1)
    sg = np.sqrt(((x - mu[:, None]) ** 2 * alpha).sum(axis=1))
    pool = np.concatenate([mu, sg])[:, None]
    pool = pool * weights["emb.bn.scale"][:, None] + weights["emb.bn.shift"][:, None]
    embedding = (weights["emb.conv"] @ pool + weights["emb.conv.bias"][:, None])[:, 0]
    return embedding / np.linalg.norm(embedding)


def main() -> None:
    rng = np.random.default_rng(20261116)
    weights: dict[str, np.ndarray] = {}

    def weight(name: str, shape: tuple[int, ...]) -> None:
        weights[name] = (rng.standard_normal(shape) * 0.25).astype(np.float32)

    for index, (in_channels, out_channels, kernel, repeats, residual) in enumerate(BLOCKS):
        for repeat in range(repeats):
            input_width = in_channels if repeat == 0 else out_channels
            weight(f"b.{index}.r.{repeat}.dw", (kernel, input_width))
            weight(f"b.{index}.r.{repeat}.pw", (out_channels, input_width))
            weight(f"b.{index}.r.{repeat}.pw.bias", (out_channels,))
        if residual:
            weight(f"b.{index}.res", (out_channels, in_channels))
            weight(f"b.{index}.res.bias", (out_channels,))
        hidden = out_channels // SE_REDUCTION
        weight(f"b.{index}.se.w1", (hidden, out_channels))
        weight(f"b.{index}.se.w2", (out_channels, hidden))
    last = BLOCKS[-1][1]
    weight("attn.conv0", (ATTENTION, 3 * last))
    weight("attn.conv0.bias", (ATTENTION,))
    weights["attn.bn.scale"] = (rng.standard_normal(ATTENTION) * 0.2 + 1.0).astype(np.float32)
    weight("attn.bn.shift", (ATTENTION,))
    weight("attn.conv2", (last, ATTENTION))
    weight("attn.conv2.bias", (last,))
    weights["emb.bn.scale"] = (rng.standard_normal(2 * last) * 0.2 + 1.0).astype(np.float32)
    weight("emb.bn.shift", (2 * last,))
    weight("emb.conv", (EMBED_DIM, 2 * last))
    weight("emb.conv.bias", (EMBED_DIM,))

    features = (rng.standard_normal((FRAMES, FEAT_DIM)) * 0.8).astype(np.float32)
    expected = forward(features, weights, FRAMES)

    root = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
    root.mkdir(parents=True, exist_ok=True)
    model = root / "tiny-titanet.gguf"
    writer = gguf.GGUFWriter(str(model), "titanet")
    writer.add_name("TitaNet tiny fixture")
    for key, value in {
        "sample_rate": 16000,
        "feat_dim": FEAT_DIM,
        "embedding_dim": EMBED_DIM,
        "n_fft": 512,
        "frame_length_samples": 400,
        "frame_shift_samples": 160,
        "preemphasis": 0.97,
        "mel_low_freq": 0.0,
        "mel_high_freq": 7600.0,
        "log_eps": float(np.finfo(np.float32).eps),
        "attention_channels": ATTENTION,
        "se_reduction": SE_REDUCTION,
    }.items():
        if isinstance(value, int):
            writer.add_uint32(f"titanet.{key}", value)
        else:
            writer.add_float32(f"titanet.{key}", float(value))
    writer.add_string("titanet.window", "hann")
    writer.add_uint32("titanet.blocks", len(BLOCKS))
    for index, (in_channels, out_channels, kernel, repeats, residual) in enumerate(BLOCKS):
        writer.add_uint32(f"titanet.block.{index}.in_channels", in_channels)
        writer.add_uint32(f"titanet.block.{index}.out_channels", out_channels)
        writer.add_uint32(f"titanet.block.{index}.kernel", kernel)
        writer.add_uint32(f"titanet.block.{index}.repeats", repeats)
        writer.add_uint32(f"titanet.block.{index}.residual", int(residual))
    for name, array in weights.items():
        writer.add_tensor(name, np.ascontiguousarray(array))
    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()

    (root / "tiny-titanet.json").write_text(
        json.dumps(
            {
                "features": features.reshape(-1).tolist(),
                "frames": FRAMES,
                "expected": expected.tolist(),
            }
        )
    )
    print(f"wrote {model} ({model.stat().st_size} bytes) and tiny-titanet.json")


if __name__ == "__main__":
    main()
