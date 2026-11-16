# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "onnx", "gguf>=0.10.0", "huggingface-hub>=0.20"]
# ///
"""Export NVIDIA TitaNet-Large to the GGUF read by titanet-rs.

    uv run scripts/export.py --out titanet-large-Q8_0.gguf --dtype q8_0
    uv run scripts/export.py --out titanet-large-F16.gguf --dtype f16

The source is the ONNX export of NVIDIA's NeMo checkpoint published in
`csukuangfj/speaker-embedding-models`; pass `--onnx` for a local file. Every
convolutional weight already carries its folded batch normalization, exactly
as in the ONNX graph. Only the attention and embedding batch norms are still
separate; they are folded here into a scale/shift pair.

Layout, in GGML dimension order: the crate keeps activations as `[C, T]`
(channels, time), so every 1x1 convolution and the squeeze-excite matrices are
stored as `[in, out]` matrices (numpy keeps the reversed shape, `[out, in]`),
depthwise kernels as `[channels, kernel]`, and biases/normalization vectors as
1-D tensors.
"""

from __future__ import annotations

import argparse
import hashlib
import time
from pathlib import Path

import gguf
import numpy as np
import onnx
from gguf import GGMLQuantizationType
from huggingface_hub import hf_hub_download, model_info
from onnx import numpy_helper

ARCH = "titanet"
SOURCE_REPO = "csukuangfj/speaker-embedding-models"
SOURCE_FILE = "nemo_en_titanet_large.onnx"

# Per block: (in_channels, out_channels, kernel, repeats, residual).
BLOCKS = [
    (80, 1024, 3, 1, False),
    (1024, 1024, 7, 3, True),
    (1024, 1024, 11, 3, True),
    (1024, 1024, 15, 3, True),
    (1024, 3072, 1, 1, False),
]

# Anonymous pointwise and residual convolution weights, in graph order.
POINTWISE = {
    0: ["onnx::Conv_575"],
    1: ["onnx::Conv_578", "onnx::Conv_581", "onnx::Conv_584"],
    2: ["onnx::Conv_590", "onnx::Conv_593", "onnx::Conv_596"],
    3: ["onnx::Conv_602", "onnx::Conv_605", "onnx::Conv_608"],
    4: ["onnx::Conv_614"],
}
POINTWISE_BIAS = {
    0: ["onnx::Conv_576"],
    1: ["onnx::Conv_579", "onnx::Conv_582", "onnx::Conv_585"],
    2: ["onnx::Conv_591", "onnx::Conv_594", "onnx::Conv_597"],
    3: ["onnx::Conv_603", "onnx::Conv_606", "onnx::Conv_609"],
    4: ["onnx::Conv_615"],
}
RESIDUAL = {1: "onnx::Conv_587", 2: "onnx::Conv_599", 3: "onnx::Conv_611"}
RESIDUAL_BIAS = {1: "onnx::Conv_588", 2: "onnx::Conv_600", 3: "onnx::Conv_612"}
SE = {
    0: ("onnx::MatMul_620", "onnx::MatMul_621"),
    1: ("onnx::MatMul_626", "onnx::MatMul_627"),
    2: ("onnx::MatMul_632", "onnx::MatMul_633"),
    3: ("onnx::MatMul_638", "onnx::MatMul_639"),
    4: ("onnx::MatMul_644", "onnx::MatMul_645"),
}

MEL = {
    "sample_rate": 16000,
    "feat_dim": 80,
    "embedding_dim": 192,
    "n_fft": 512,
    "frame_length_samples": 400,
    "frame_shift_samples": 160,
    "preemphasis": 0.97,
    "mel_low_freq": 0.0,
    "mel_high_freq": 7600.0,
    "log_eps": float(np.finfo(np.float32).eps),
    "attention_channels": 128,
    "se_reduction": 8,
}


def load_source(args) -> tuple[Path, dict]:
    if args.onnx:
        path = Path(args.onnx)
        revision = args.revision or "local"
    else:
        info = model_info(args.repo, revision=args.revision)
        revision = info.sha
        path = Path(
            hf_hub_download(repo_id=args.repo, filename=args.file, revision=revision, local_files_only=False)
        )
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return path, {"repo": args.repo, "revision": revision, "file": args.file, "sha256": digest}


def bn_scale_shift(tensors: dict[str, np.ndarray], prefix: str, eps: float) -> tuple[np.ndarray, np.ndarray]:
    gamma = tensors[f"{prefix}.weight"].astype(np.float32)
    beta = tensors[f"{prefix}.bias"].astype(np.float32)
    mean = tensors[f"{prefix}.running_mean"].astype(np.float32)
    var = tensors[f"{prefix}.running_var"].astype(np.float32)
    scale = gamma / np.sqrt(var + np.float32(eps))
    shift = beta - mean * scale
    return scale, shift


def bn_epsilon(model: onnx.ModelProto, prefix: str) -> float:
    for node in model.graph.node:
        if node.op_type == "BatchNormalization" and f"{prefix}.weight" in node.input:
            return next((float(a.f) for a in node.attribute if a.name == "epsilon"), 1e-5)
    raise SystemExit(f"no BatchNormalization with {prefix} weights")


class Emitter:
    def __init__(self, writer: gguf.GGUFWriter, dtype: str):
        self.writer = writer
        self.dtype = dtype
        self.bytes = 0
        self.labels: dict[str, int] = {}

    def __call__(self, name: str, array: np.ndarray) -> None:
        array = np.ascontiguousarray(array, dtype=np.float32)
        # Only matmul weights are reduced precision: biases, normalization
        # vectors and depthwise kernels are combined elementwise with F32
        # activations, where GGML requires matching types.
        is_matrix = array.ndim == 2 and not name.endswith(".dw")
        if self.dtype == "f32" or not is_matrix:
            self.writer.add_tensor(name, array)
            self.bytes += array.nbytes
            label = "f32"
        elif self.dtype == "f16" or array.shape[-1] % 32 != 0:
            half = array.astype(np.float16)
            self.writer.add_tensor(name, half)
            self.bytes += half.nbytes
            label = "f16"
        else:
            quantized = gguf.quants.quantize(array, GGMLQuantizationType.Q8_0)
            self.writer.add_tensor(name, quantized, raw_dtype=GGMLQuantizationType.Q8_0)
            # 32 values per block plus a 2-byte scale, divided into the row size.
            self.bytes += (array.size // 32) * 34
            label = "q8_0"
        self.labels[label] = self.labels.get(label, 0) + 1
        print(f"[export] {name:28s} {str(array.shape):16s} {label}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--onnx", type=Path, default=None, help="local ONNX file; default downloads --repo/--file")
    parser.add_argument("--repo", default=SOURCE_REPO)
    parser.add_argument("--file", default=SOURCE_FILE)
    parser.add_argument("--revision", default=None)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--dtype", choices=["f32", "f16", "q8_0"], default="q8_0")
    args = parser.parse_args()

    started = time.perf_counter()
    source, provenance = load_source(args)
    print(f"[export] source {source} ({provenance['sha256'][:12]})")
    model = onnx.load(str(source))
    tensors = {i.name: numpy_helper.to_array(i).astype(np.float32) for i in model.graph.initializer}

    writer = gguf.GGUFWriter(str(args.out), ARCH)
    writer.add_name("NVIDIA TitaNet-Large")
    writer.add_description("TitaNet-Large speaker embedding, exported for titanet-rs")
    writer.add_string(f"{ARCH}.source.repo", provenance["repo"])
    writer.add_string(f"{ARCH}.source.revision", provenance["revision"])
    writer.add_string(f"{ARCH}.source.file", provenance["file"])
    writer.add_string(f"{ARCH}.source.sha256", provenance["sha256"])
    writer.add_string(f"{ARCH}.license", "cc-by-4.0")
    writer.add_string(f"{ARCH}.attribution", "NVIDIA TitaNet-Large (CC-BY-4.0)")
    for key, value in MEL.items():
        if isinstance(value, int):
            writer.add_uint32(f"{ARCH}.{key}", value)
        else:
            writer.add_float32(f"{ARCH}.{key}", float(value))
    writer.add_string(f"{ARCH}.window", "hann")
    writer.add_uint32(f"{ARCH}.blocks", len(BLOCKS))
    for index, (in_channels, out_channels, kernel, repeats, residual) in enumerate(BLOCKS):
        writer.add_uint32(f"{ARCH}.block.{index}.in_channels", in_channels)
        writer.add_uint32(f"{ARCH}.block.{index}.out_channels", out_channels)
        writer.add_uint32(f"{ARCH}.block.{index}.kernel", kernel)
        writer.add_uint32(f"{ARCH}.block.{index}.repeats", repeats)
        writer.add_uint32(f"{ARCH}.block.{index}.residual", int(residual))

    emit = Emitter(writer, args.dtype)
    for index, (in_channels, _, kernel, repeats, residual) in enumerate(BLOCKS):
        for repeat in range(repeats):
            depthwise = tensors[f"encoder.encoder.{index}.mconv.{repeat * 5}.conv.weight"]
            # (channels, 1, kernel) -> (kernel, channels): squeezing alone keeps
            # channel-major rows, so transpose to make each tap a contiguous
            # [channels] vector in GGML order. A repeat after the first sees the
            # block output width, not the block input width.
            channels = depthwise.shape[0]
            emit(f"b.{index}.r.{repeat}.dw", depthwise.reshape(channels, kernel).T)
            emit(f"b.{index}.r.{repeat}.pw", tensors[POINTWISE[index][repeat]][:, :, 0])
            emit(f"b.{index}.r.{repeat}.pw.bias", tensors[POINTWISE_BIAS[index][repeat]])
        if residual:
            emit(f"b.{index}.res", tensors[RESIDUAL[index]][:, :, 0])
            emit(f"b.{index}.res.bias", tensors[RESIDUAL_BIAS[index]])
        # Squeeze-excite matrices in [in, out] order.
        emit(f"b.{index}.se.w1", tensors[SE[index][0]].T)
        emit(f"b.{index}.se.w2", tensors[SE[index][1]].T)

    attn_eps = bn_epsilon(model, "decoder._pooling.attention_layer.0.bn")
    emb_eps = bn_epsilon(model, "decoder.emb_layers.0.0")
    attn_scale, attn_shift = bn_scale_shift(tensors, "decoder._pooling.attention_layer.0.bn", attn_eps)
    emb_scale, emb_shift = bn_scale_shift(tensors, "decoder.emb_layers.0.0", emb_eps)
    emit("attn.conv0", tensors["decoder._pooling.attention_layer.0.conv_layer.weight"][:, :, 0])
    emit("attn.conv0.bias", tensors["decoder._pooling.attention_layer.0.conv_layer.bias"])
    emit("attn.bn.scale", attn_scale)
    emit("attn.bn.shift", attn_shift)
    emit("attn.conv2", tensors["decoder._pooling.attention_layer.2.weight"][:, :, 0])
    emit("attn.conv2.bias", tensors["decoder._pooling.attention_layer.2.bias"])
    emit("emb.bn.scale", emb_scale)
    emit("emb.bn.shift", emb_shift)
    emit("emb.conv", tensors["decoder.emb_layers.0.1.weight"][:, :, 0])
    emit("emb.conv.bias", tensors["decoder.emb_layers.0.1.bias"])

    writer.write_header_to_file()
    writer.write_kv_data_to_file()
    writer.write_tensors_to_file()
    writer.close()
    size = args.out.stat().st_size
    print(f"[export] wrote {args.out} ({size / 1e6:.1f} MB, {emit.labels}) in {time.perf_counter() - started:.1f}s")
    print(f"[export] sha256 {hashlib.sha256(args.out.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
