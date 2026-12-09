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
- EMBEDDING_MAX_INPUTS (16), EMBEDDING_MAX_BODY_BYTES (2 MiB): requests above are rejected with 413
- EMBEDDING_MAX_CHARS (16000): a longer text is rejected with 413; the tokenizer keeps the cut-off rest of a text in
  memory, so raw texts of megabytes would raise the memory above the measured worst case (chunks have <= 1500 chars)
- EMBEDDING_MAX_PENDING (4): embedding requests that run or wait for the model; more get 503 with Retry-After
- EMBEDDING_MAX_CONNECTIONS (32): open connections; more are closed at once (bounds threads and buffered bodies)
- EMBEDDING_SOCKET_TIMEOUT (30): the whole request (request line, headers and body) must arrive within this many seconds
  after the connection is ready for it, else the connection is closed without answer; this also ends idle connections
- EMBEDDING_PORT (7997), EMBEDDING_HOST (0.0.0.0)

HTTP hardening: a body needs a valid Content-Length (no Transfer-Encoding); every error answer closes the connection,
so an unread body can never be parsed as the next request; the log and error answers never repeat request data.
A request takes a place among EMBEDDING_MAX_PENDING only after its body has arrived, so slow clients cannot block the
model; they only hold one of EMBEDDING_MAX_CONNECTIONS, and only for EMBEDDING_SOCKET_TIMEOUT seconds.
A request whose client has closed the connection stops after the current text. A request that missed its deadline gets
no work and no answer. The log never shows a client address or a traceback of a connection failure (#743).

Texts are never logged. Only the standard library, numpy, onnxruntime and tokenizers are used (MIT/BSD/Apache-2.0).
"""

from __future__ import annotations

import json
import logging
import os
import select
import socket
import sys
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import ctypes
import ctypes.util

# onnxruntime >= 1.32 on Linux sends usage telemetry to Microsoft (mobile.events.data.microsoft.com, measured in #692)
# even after disable_telemetry_events(). Only this variable, set before the import, stops it. The Dockerfile sets it too.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402
from tokenizers import Tokenizer  # noqa: E402

ort.disable_telemetry_events()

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
MAX_INPUTS = env_int("EMBEDDING_MAX_INPUTS", 16)
MAX_CHARS = env_int("EMBEDDING_MAX_CHARS", 16000)
MAX_BODY = env_int("EMBEDDING_MAX_BODY_BYTES", 2 * 1024 * 1024)
MAX_PENDING = env_int("EMBEDDING_MAX_PENDING", 4)
MAX_CONNECTIONS = env_int("EMBEDDING_MAX_CONNECTIONS", 32)
SOCKET_TIMEOUT = env_int("EMBEDDING_SOCKET_TIMEOUT", 30)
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


class ClientGone(Exception):
    """The client closed the connection while its texts were embedded."""


class Model:
    def __init__(self) -> None:
        self.ready = False
        self.lock = threading.Lock()  # one model run at a time: memory stays bounded by one text of MAX_TOKENS
        # Requests that run or wait for the lock; each holds its parsed body, so their number is bounded.
        self.pending = threading.BoundedSemaphore(MAX_PENDING)
        self.tokenizer = None
        self.session = None

    def load(self) -> None:
        started = time.monotonic()
        tokenizer = Tokenizer.from_file(os.path.join(MODEL_DIR, "tokenizer.json"))
        tokenizer.enable_truncation(max_length=MAX_TOKENS)
        tokenizer.no_padding()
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
        # Only an optimisation: a failure here (or a system without posix_fadvise) must not stop the service.
        try:
            descriptor = os.open(model_path, os.O_RDONLY)
            try:
                os.posix_fadvise(descriptor, 0, 0, os.POSIX_FADV_DONTNEED)
            finally:
                os.close(descriptor)
        except (OSError, AttributeError) as error:
            LOG.warning("could not drop the model file from the page cache: %s", type(error).__name__)
        names = [output.name for output in session.get_outputs()]
        if "last_hidden_state" not in names:
            raise RuntimeError(f"model has no output last_hidden_state (outputs: {names})")
        release_free_memory()  # the protobuf copy of the weights is freed now; give the pages back to the system
        self.tokenizer, self.session = tokenizer, session
        self.ready = True
        LOG.info("model loaded in %.1f s (threads=%d, max_tokens=%d)", time.monotonic() - started, THREADS, MAX_TOKENS)

    def embed(self, texts: list[str], client_gone=lambda: False) -> tuple[list[list[float]], int]:
        assert self.tokenizer is not None and self.session is not None
        vectors: list[list[float]] = []
        tokens = 0
        with self.lock:
            for encoded in self.tokenizer.encode_batch(texts):
                if client_gone():  # nobody reads the answer any more; free the model for the next request
                    raise ClientGone(f"{len(vectors)} of {len(texts)}")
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
    timeout = SOCKET_TIMEOUT  # per receive; the deadline in handle_one_request bounds the whole request

    expired = False  # set by the deadline timer: the request did not arrive in time and its connection is shut down

    def handle_one_request(self) -> None:
        # The socket timeout only bounds each single receive: a client sending one byte every few seconds would hold the
        # connection for ever. A timer closes the connection if the request has not fully arrived in time (#692).
        self.expired = False
        self.deadline = threading.Timer(SOCKET_TIMEOUT, self.too_slow)
        self.deadline.daemon = True
        self.deadline.start()
        try:
            super().handle_one_request()
        finally:
            self.deadline.cancel()

    def too_slow(self) -> None:
        self.expired = True
        LOG.info("request not complete after %d s, connection closed", SOCKET_TIMEOUT)
        try:
            self.connection.shutdown(socket.SHUT_RDWR)  # wakes the blocked read; the handler then ends
        except OSError:
            pass

    def version_string(self) -> str:
        return self.server_version  # no Python version in the Server header

    ROUTES = ("/health", "/v1/models", "/models", "/v1/embeddings", "/embeddings")

    def route(self) -> str:
        """Known route of the request or "-"; anything else may contain request data and is never logged."""
        path = (getattr(self, "path", "") or "").split("?")[0].rstrip("/")
        return path if path in self.ROUTES else "-"

    def log_request(self, code: object = "-", size: object = "-") -> None:
        method = self.command if self.command in ("GET", "POST") else "-"
        LOG.info("%s %s %s", method, self.route(), getattr(code, "value", code))  # method, known path, status only

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - signature of the base class
        # Only reached through log_error, whose arguments can contain the raw request line; never log them.
        LOG.info("request rejected")

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        if getattr(self, "request_version", "HTTP/0.9") == "HTTP/0.9":
            # Unparsable request line or version: an answer would have no status line (HTTP/0.9); just close.
            self.close_connection = True
            return
        # The base class answers with HTML that repeats parts of the request line; answer with a fixed text instead.
        try:
            phrase = HTTPStatus(code).phrase
        except ValueError:
            phrase = "error"
        self.error(code, phrase.lower())

    def send_json(self, status: int, payload: dict, headers: dict[str, str] | None = None) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        if self.close_connection:
            self.send_header("connection", "close")
        try:
            self.end_headers()
            self.wfile.write(body)
        except OSError as error:  # the client has closed the connection (or the deadline did): nobody reads the answer
            self.close_connection = True
            LOG.info("answer not delivered, client gone (%s)", type(error).__name__)

    def error(self, status: int, message: str, headers: dict[str, str] | None = None) -> None:
        # Always close: the body of the request may be unread, and it must never be parsed as the next request.
        self.close_connection = True
        kind = "invalid_request_error" if status < 500 else "server_error"
        self.send_json(status, {"error": {"message": message, "type": kind}}, headers)

    def client_gone(self) -> bool:
        """True if the client has closed the connection (readable socket with no data)."""
        try:
            readable, _, _ = select.select([self.connection], [], [], 0)
            return bool(readable) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except OSError:
            return True

    def body_length(self) -> int | None:
        """Content-Length as a non-negative integer, or None if the body cannot be read safely."""
        if self.headers.get("transfer-encoding") is not None:
            return None
        values = self.headers.get_all("content-length") or []
        if len(values) != 1:
            return None
        raw = values[0].strip()
        if not raw or not raw.isascii() or not raw.isdigit():  # rejects "-1", "+5", "1_0", " ", non-ASCII digits
            return None
        return int(raw)

    def abandoned(self) -> bool:
        """True if the deadline has closed this connection: the parsed (partial) request gets no work and no answer (#743)."""
        if self.expired:
            self.close_connection = True
        return self.expired

    def do_GET(self) -> None:  # noqa: N802 - name given by BaseHTTPRequestHandler
        if self.abandoned():
            return
        if self.headers.get("transfer-encoding") is not None or self.headers.get("content-length", "0").strip() != "0":
            self.close_connection = True  # a GET with a body: do not read it, do not keep the connection
        path = self.route()
        if path == "/health":
            self.send_json(200 if MODEL.ready else 503, {"status": "ok" if MODEL.ready else "loading"})
        elif path in ("/v1/models", "/models"):
            self.send_json(200, {"object": "list", "data": [{"id": SERVED_NAME, "object": "model", "owned_by": "bloommd"}]})
        else:
            self.error(404, "not found")

    def do_POST(self) -> None:  # noqa: N802
        if self.abandoned():
            return
        length = self.body_length()
        if length is None:
            self.error(411, "a body with a valid content-length is required (no transfer-encoding)")
            return
        if length > MAX_BODY:
            self.error(413, f"body larger than {MAX_BODY} bytes")
            return
        if self.route() not in ("/v1/embeddings", "/embeddings"):
            self.error(404, "not found")
            return
        if not MODEL.ready:
            self.error(503, "model is loading", {"retry-after": "10"})
            return
        # Read the body before taking a place in the queue: a slow upload must not block the model (#692). At most
        # MAX_CONNECTIONS bodies of MAX_BODY bytes are buffered at a time.
        body = self.rfile.read(length)
        self.deadline.cancel()  # the request has arrived; the model run may take longer than the deadline
        if len(body) != length or self.abandoned():
            self.close_connection = True  # client stopped sending or was too slow; nothing to answer to
            return
        if not MODEL.pending.acquire(blocking=False):
            self.error(503, f"busy: {MAX_PENDING} requests run or wait", {"retry-after": "5"})
            return
        self.body, body = body, b""  # embeddings() drops it after parsing; no second reference stays in this frame
        try:
            self.embeddings()
        finally:
            MODEL.pending.release()

    def embeddings(self) -> None:
        body, self.body = self.body, b""
        try:
            request = json.loads(body)
        except (ValueError, UnicodeDecodeError, RecursionError):
            self.error(400, "body is not valid JSON")
            return
        del body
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
        if any(len(t) > MAX_CHARS for t in texts):
            self.error(413, f"an input has more than {MAX_CHARS} characters")
            return
        try:
            vectors, tokens = MODEL.embed(texts, self.client_gone)
        except ClientGone as gone:
            LOG.info("client closed the connection, stopped after %s texts", gone)
            self.close_connection = True
            return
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


class Server(ThreadingHTTPServer):
    """ThreadingHTTPServer with at most MAX_CONNECTIONS open connections (one thread each)."""

    daemon_threads = True

    def __init__(self, *args: object, **kwargs: object) -> None:
        super().__init__(*args, **kwargs)
        self.slots = threading.BoundedSemaphore(MAX_CONNECTIONS)

    def process_request(self, request, client_address) -> None:  # noqa: ANN001 - signature of the base class
        if not self.slots.acquire(blocking=False):
            LOG.warning("more than %d connections, closing a new one", MAX_CONNECTIONS)
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address) -> None:  # noqa: ANN001
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address) -> None:  # noqa: ANN001
        # The base class prints the client address and a traceback to stderr (#692, #743). Log only the kind of failure.
        LOG.warning("connection failed (%s)", type(sys.exc_info()[1]).__name__)


def load_or_exit() -> None:
    try:
        MODEL.load()
    except Exception:  # noqa: BLE001 - a service without model must stop so the orchestrator restarts it
        LOG.exception("model could not be loaded")
        os._exit(1)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s", stream=sys.stdout)
    server = Server((HOST, PORT), Handler)  # /health answers 503 while the model loads
    threading.Thread(target=load_or_exit, name="load", daemon=True).start()
    LOG.info("listening on %s:%d", HOST, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
