"""Lean embedding service for BGE-M3 int8/ONNX (#692): OpenAI-compatible `POST /v1/embeddings`, no torch.

Why it exists: Infinity 0.0.80-cpu (torch + optimum) is OOMKilled in a container with a 2 or 3 GiB limit
(measurement in docs/SEMANTISCHE-SUCHE.md 6.1, "Stand W12-4"). This service loads the same model file with
onnxruntime and tokenizers only and stays far below 2 GiB.

Contract (fits packages/core/src/embedding.ts unchanged):
- `POST /v1/embeddings` with `{"model": "...", "input": str | [str], "encoding_format": "float"}`.
- Answer `{"object": "list", "data": [{"object": "embedding", "index": i, "embedding": [1024 floats]}], "model", "usage"}`.
- Vector = CLS token of `last_hidden_state`, L2-normalised (BGE-M3 dense retrieval, same as Infinity --pooling-method cls).
- One text per model run, never padded batches: the int8 graph quantises activations per run (DynamicQuantizeLinear),
  so padding of a batch changes the vector of a text (cosine 0.983 against the same text alone, measured in #692).
  One text per run gives the same vector for the same text every time, is faster on CPU and needs the least memory.
- `GET /health` is 200 only after the model is loaded (readiness and liveness probe).

Limits (environment, all optional):
- EMBEDDING_MODEL_DIR (/models/bge-m3-int8), EMBEDDING_ONNX_FILE (onnx/model_quantized.onnx)
- EMBEDDING_SERVED_MODEL_NAME (BAAI/bge-m3): value of `model` that is accepted and answered; a missing `model` is accepted
- EMBEDDING_THREADS (2): onnxruntime intra-op threads; set to the CPU limit of the container, never to the node CPUs
- EMBEDDING_MAX_TOKENS (1024): longer texts are truncated; a chunk has at most 1500 characters (docs 3.4, W12-3)
- EMBEDDING_MAX_INPUTS (64), EMBEDDING_MAX_BODY_BYTES (2 MiB): requests above are rejected with 413
- EMBEDDING_PORT (7997), EMBEDDING_HOST (0.0.0.0)

Texts are never logged. Only the standard library, numpy, onnxruntime and tokenizers are used (MIT/BSD/Apache-2.0).
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import ctypes
import ctypes.util

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

LOG = logging.getLogger("embedding")


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    value = int(raw)
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


MODEL_DIR = os.environ.get("EMBEDDING_MODEL_DIR", "/models/bge-m3-int8")
ONNX_FILE = os.environ.get("EMBEDDING_ONNX_FILE", "onnx/model_quantized.onnx")
SERVED_NAME = os.environ.get("EMBEDDING_SERVED_MODEL_NAME", "BAAI/bge-m3")
THREADS = env_int("EMBEDDING_THREADS", 2)
MAX_TOKENS = env_int("EMBEDDING_MAX_TOKENS", 1024)
MAX_INPUTS = env_int("EMBEDDING_MAX_INPUTS", 64)
MAX_BODY = env_int("EMBEDDING_MAX_BODY_BYTES", 2 * 1024 * 1024)
PORT = env_int("EMBEDDING_PORT", 7997)
HOST = os.environ.get("EMBEDDING_HOST", "0.0.0.0")


def release_free_memory() -> None:
    """Returns freed heap pages to the system (glibc `malloc_trim`); does nothing on other C libraries."""
    name = ctypes.util.find_library("c")
    if not name:
        return
    trim = getattr(ctypes.CDLL(name), "malloc_trim", None)
    if trim is not None:
        trim(0)


class Model:
    def __init__(self) -> None:
        self.ready = False
        self.lock = threading.Lock()  # one model run at a time: memory stays bounded by one text of MAX_TOKENS
        self.tokenizer = None
        self.session = None

    def load(self) -> None:
        started = time.monotonic()
        tokenizer = Tokenizer.from_file(os.path.join(MODEL_DIR, "tokenizer.json"))
        tokenizer.enable_truncation(max_length=MAX_TOKENS)
        tokenizer.no_padding()
        ort.disable_telemetry_events()  # no usage events from onnxruntime; the texts never leave the process anyway
        options = ort.SessionOptions()
        options.intra_op_num_threads = THREADS
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        # Basic optimisations only (constant folding, redundant nodes). ORT_ENABLE_ALL fuses the int8 operators and gives
        # other vectors for the same text (#692); the vectors must stay those of the plain graph.
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        # Keep the memory arena of onnxruntime (its default). Without it every tensor goes through glibc malloc, which
        # fragments: one text of 512 tokens raised the process memory by about 1.1 GiB and 16 texts at 1024 tokens were
        # OOMKilled at 2 GiB (#692). With the arena the memory grows once to the largest input (at most MAX_TOKENS).
        options.enable_cpu_mem_arena = True
        options.enable_mem_pattern = True
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        # CPU provider only. Infinity's CPU image ships onnxruntime-openvino and then compiles the graph with OpenVINO,
        # which was OOMKilled with 3 GiB (#692).
        model_path = os.path.join(MODEL_DIR, ONNX_FILE)
        session = ort.InferenceSession(model_path, options, providers=["CPUExecutionProvider"])
        # The weights now live in the session; drop the file from the page cache so it does not count against the
        # memory limit of the container (about 550 MiB, reclaimable but visible in memory.current).
        descriptor = os.open(model_path, os.O_RDONLY)
        try:
            os.posix_fadvise(descriptor, 0, 0, os.POSIX_FADV_DONTNEED)
        finally:
            os.close(descriptor)
        names = [output.name for output in session.get_outputs()]
        if "last_hidden_state" not in names:
            raise RuntimeError(f"model has no output last_hidden_state (outputs: {names})")
        release_free_memory()  # the protobuf copy of the weights is freed now; give the pages back to the system
        self.tokenizer, self.session = tokenizer, session
        self.ready = True
        LOG.info("model loaded in %.1f s (threads=%d, max_tokens=%d)", time.monotonic() - started, THREADS, MAX_TOKENS)

    def embed(self, texts: list[str]) -> tuple[list[list[float]], int]:
        assert self.tokenizer is not None and self.session is not None
        vectors: list[list[float]] = []
        tokens = 0
        with self.lock:
            for encoded in self.tokenizer.encode_batch(texts):
                ids = np.asarray([encoded.ids], dtype=np.int64)
                mask = np.ones_like(ids)
                tokens += ids.shape[1]
                hidden = self.session.run(["last_hidden_state"], {"input_ids": ids, "attention_mask": mask})[0]
                cls = hidden[0, 0, :].astype(np.float32)
                cls /= max(float(np.linalg.norm(cls)), 1e-12)
                vectors.append(cls.tolist())
        return vectors, tokens


MODEL = Model()


class Handler(BaseHTTPRequestHandler):
    server_version = "bloommd-embedding"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - signature of the base class
        LOG.info("%s %s", self.command, self.path.split("?")[0])  # method and path only, never a body

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def error(self, status: int, message: str) -> None:
        self.send_json(status, {"error": {"message": message, "type": "invalid_request_error" if status < 500 else "server_error"}})

    def do_GET(self) -> None:  # noqa: N802 - name given by BaseHTTPRequestHandler
        path = self.path.split("?")[0].rstrip("/")
        if path == "/health":
            self.send_json(200 if MODEL.ready else 503, {"status": "ok" if MODEL.ready else "loading"})
        elif path in ("/v1/models", "/models"):
            self.send_json(200, {"object": "list", "data": [{"id": SERVED_NAME, "object": "model", "owned_by": "bloommd"}]})
        else:
            self.error(404, "not found")

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?")[0].rstrip("/")
        if path not in ("/v1/embeddings", "/embeddings"):
            self.error(404, "not found")
            return
        if not MODEL.ready:
            self.error(503, "model is loading")
            return
        try:
            length = int(self.headers.get("content-length", ""))
        except ValueError:
            self.error(411, "content-length required")
            return
        if length > MAX_BODY:
            self.close_connection = True
            self.error(413, f"body larger than {MAX_BODY} bytes")
            return
        try:
            request = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            self.error(400, "body is not valid JSON")
            return
        if not isinstance(request, dict):
            self.error(400, "body must be a JSON object")
            return
        model = request.get("model")
        if model is not None and model != SERVED_NAME:
            self.error(400, f"unknown model, served model is {SERVED_NAME}")
            return
        if request.get("encoding_format", "float") != "float":
            self.error(400, "only encoding_format float is supported")
            return
        texts = request.get("input")
        if isinstance(texts, str):
            texts = [texts]
        if not isinstance(texts, list) or not texts or not all(isinstance(t, str) for t in texts):
            self.error(400, "input must be a non-empty string or a non-empty list of strings")
            return
        if len(texts) > MAX_INPUTS:
            self.error(413, f"more than {MAX_INPUTS} inputs")
            return
        try:
            vectors, tokens = MODEL.embed(texts)
        except Exception:  # noqa: BLE001 - the text must not reach the log, only the kind of failure
            LOG.exception("embedding failed for %d inputs", len(texts))
            self.error(500, "embedding failed")
            return
        self.send_json(
            200,
            {
                "object": "list",
                "data": [{"object": "embedding", "index": i, "embedding": v} for i, v in enumerate(vectors)],
                "model": SERVED_NAME,
                "usage": {"prompt_tokens": tokens, "total_tokens": tokens},
            },
        )


def load_or_exit() -> None:
    try:
        MODEL.load()
    except Exception:  # noqa: BLE001 - a service without model must stop so the orchestrator restarts it
        LOG.exception("model could not be loaded")
        os._exit(1)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s", stream=sys.stdout)
    server = ThreadingHTTPServer((HOST, PORT), Handler)  # /health answers 503 while the model loads
    server.daemon_threads = True
    threading.Thread(target=load_or_exit, name="load", daemon=True).start()
    LOG.info("listening on %s:%d", HOST, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
