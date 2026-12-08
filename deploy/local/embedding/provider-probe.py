"""Loads the int8 BGE-M3 model with one onnxruntime execution provider and prints memory.peak (#692, cause of the OOM).

Runs inside the Infinity image, which ships onnxruntime-openvino:

  docker run --rm --platform linux/amd64 --memory=3g --memory-swap=3g --cpus=2 \
    -v "$EMBEDDING_MODEL_DIR:/models/bge-m3-int8:ro" -v "$PWD/deploy/local/embedding/provider-probe.py:/probe.py:ro" \
    --entrypoint /app/.venv/bin/python michaelf34/infinity:0.0.80-cpu@sha256:b9cb35a93a793a2808d5c1bd78ecafacc8c0dafb2e233f961b96e405b8bc4a30 \
    /probe.py OpenVINOExecutionProvider        # or CPUExecutionProvider
"""

import sys
import time

import onnxruntime as ort

provider = sys.argv[1]


def peak_mib() -> float:
    with open("/sys/fs/cgroup/memory.peak") as f:
        return int(f.read()) / 2**20


options = ort.SessionOptions()
options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
print("available", ort.get_available_providers(), flush=True)
print("before", f"{peak_mib():.0f} MiB", flush=True)
started = time.time()
session = ort.InferenceSession("/models/bge-m3-int8/onnx/model_quantized.onnx", options, providers=[provider])
print(provider, "loaded", f"{time.time() - started:.0f} s", "providers", session.get_providers(), "peak", f"{peak_mib():.0f} MiB", flush=True)
