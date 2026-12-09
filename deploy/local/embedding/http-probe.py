#!/usr/bin/env python3
"""HTTP checks for the embedding service (#692, #743): limits, error answers, slow clients (slow headers, aborted requests), no request data, client address or traceback in answers or log.

Usage (service started with a short socket timeout, so the slow-client check runs fast):
  docker run -d --name emb-http --memory=2g --cpus=2 --read-only --tmpfs /tmp -p 127.0.0.1:7997:7997 \
    -e EMBEDDING_SOCKET_TIMEOUT=5 -v "$EMBEDDING_MODEL_DIR:/models/bge-m3-int8:ro" bloommd-embedding:local
  python3 deploy/local/embedding/http-probe.py --port 7997 --socket-timeout 5 --container emb-http [--busy]

Exit 0 = every check passed, 1 = a check failed (each line says which). Only the Python standard library.
Defaults of the service: EMBEDDING_MAX_INPUTS 16, EMBEDDING_MAX_CHARS 16000, EMBEDDING_MAX_BODY_BYTES 2 MiB,
EMBEDDING_MAX_PENDING 4. Pass other values with the options if the service runs with other limits.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import socket
import struct
import subprocess
import sys
import threading
import time

MARKER = "PROBEMARKER" + str(random.randint(100000, 999999))  # must never show up in an answer or in the log
FAILED: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"{'ok  ' if ok else 'FAIL'} {name}{': ' + detail if detail else ''}", flush=True)
    if not ok:
        FAILED.append(name)


def connect(args: argparse.Namespace, timeout: float = 30) -> socket.socket:
    return socket.create_connection((args.host, args.port), timeout=timeout)


def read_answer(sock: socket.socket) -> tuple[int | None, dict[str, str], bytes]:
    """Reads one HTTP answer; status None if the server closed the connection without an answer."""
    data = b""
    while b"\r\n\r\n" not in data:
        chunk = sock.recv(65536)
        if not chunk:
            return None, {}, data
        data += chunk
    head, _, body = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    status = int(parts[1]) if len(parts) > 1 and parts[0].startswith("HTTP/") and parts[1].isdigit() else None
    headers = {k.strip().lower(): v.strip() for k, _, v in (line.partition(":") for line in lines[1:])}
    length = int(headers.get("content-length", "0"))
    while len(body) < length:
        chunk = sock.recv(65536)
        if not chunk:
            break
        body += chunk
    return status, headers, body


def closed_by_server(sock: socket.socket, wait: float = 5) -> bool:
    """True if the server has closed the connection (EOF or reset within `wait` seconds)."""
    sock.settimeout(wait)
    try:
        return sock.recv(1) == b""
    except (ConnectionResetError, BrokenPipeError):
        return True
    except socket.timeout:
        return False


def raw(
    args: argparse.Namespace, data: bytes, then_probe: bool = True, timeout: float = 30
) -> tuple[int | None, dict[str, str], bytes, bool]:
    """Sends raw bytes, reads the answer and checks whether the server then closes the connection."""
    with connect(args, timeout) as sock:
        sock.sendall(data)
        status, headers, body = read_answer(sock)
        closed = closed_by_server(sock) if then_probe else False
    return status, headers, body, closed


def post(path: str, payload: bytes, extra: str = "") -> bytes:
    return (
        f"POST {path} HTTP/1.1\r\nhost: probe\r\ncontent-type: application/json\r\n"
        f"content-length: {len(payload)}\r\n{extra}\r\n"
    ).encode() + payload


def embed_request(texts: list[str]) -> bytes:
    return post("/v1/embeddings", json.dumps({"model": "BAAI/bge-m3", "input": texts, "encoding_format": "float"}).encode())


def expect_error(args: argparse.Namespace, name: str, data: bytes, status: int) -> None:
    got, _, body, closed = raw(args, data)
    check(name, got == status and MARKER.encode() not in body and closed, f"status {got}, echo {MARKER.encode() in body}, closed {closed}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=7997)
    parser.add_argument("--socket-timeout", type=float, default=30, help="EMBEDDING_SOCKET_TIMEOUT of the service")
    parser.add_argument("--max-inputs", type=int, default=16)
    parser.add_argument("--max-chars", type=int, default=16000)
    parser.add_argument("--max-body", type=int, default=2 * 1024 * 1024)
    parser.add_argument("--max-pending", type=int, default=4)
    parser.add_argument("--container", help="docker container of the service; its log is searched for request data")
    parser.add_argument("--busy", action="store_true", help="also check 503 when more than max-pending requests run")
    args = parser.parse_args()

    status, _, body, _ = raw(args, b"GET /health HTTP/1.1\r\nhost: probe\r\n\r\n", then_probe=False)
    check("GET /health", status == 200, f"status {status}")
    if status != 200:
        return 1

    status, _, body, closed = raw(args, embed_request(["Ein kurzer Satz.", "Ein kurzer Satz."]), then_probe=False)
    answer = json.loads(body) if status == 200 else {}
    vectors = [item["embedding"] for item in answer.get("data", [])]
    check("POST /v1/embeddings", status == 200 and len(vectors) == 2 and len(vectors[0]) == 1024 and vectors[0] == vectors[1],
          f"status {status}, vectors {len(vectors)}")

    # Error answers: right status, no echo of request data, connection closed afterwards.
    expect_error(args, "400 invalid JSON", post("/v1/embeddings", ('{"input": "' + MARKER).encode()), 400)
    expect_error(args, "400 unknown model", post("/v1/embeddings", json.dumps({"model": MARKER, "input": "x"}).encode()), 400)
    expect_error(args, "400 empty input", post("/v1/embeddings", b'{"input": []}'), 400)
    expect_error(args, "400 encoding_format base64", post("/v1/embeddings", b'{"input": "x", "encoding_format": "base64"}'), 400)
    expect_error(args, "404 unknown path", post("/" + MARKER, b"{}"), 404)
    expect_error(args, "411 transfer-encoding", (
        "POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\ntransfer-encoding: chunked\r\n\r\n5\r\n" + MARKER[:5] + "\r\n0\r\n\r\n"
    ).encode(), 411)
    expect_error(args, "411 two content-length", post("/v1/embeddings", b'{"input": "x"}', "content-length: 14\r\n"), 411)
    expect_error(args, "411 negative content-length",
                 b"POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\ncontent-length: -1\r\n\r\n", 411)
    expect_error(args, "413 body too large (declared)",
                 f"POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\ncontent-length: {args.max_body + 1}\r\n\r\n".encode(), 413)
    expect_error(args, "413 too many inputs", embed_request(["x"] * (args.max_inputs + 1)), 413)
    expect_error(args, "413 text too long", embed_request([MARKER + "a" * args.max_chars]), 413)

    # A broken request line is closed without an answer that could repeat it.
    status, _, body, closed = raw(args, f"GARBAGE {MARKER} HTTP/9\r\n\r\n".encode())
    check("broken request line", MARKER.encode() not in body and (closed or status is None), f"status {status}, closed {closed}")

    # Slow headers (#743): the header block never ends, a byte arrives every second (so the timeout of a single receive never
    # fires; only the deadline of the whole request can end this). The service must close the connection within the
    # socket timeout + 10 s without an answer; it must not write a traceback or the client address to its log (checked below
    # with --container). The cut-off request line is the same without the trickle.
    for name, head, trickle_bytes in (
        ("slow header, one byte per second", b"POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\n", True),
        ("slow header, request line cut off", b"POST /v1/embedd", False),
    ):
        with connect(args) as sock:
            sock.sendall(head)
            started = time.monotonic()
            data: bytes | None = None
            sock.settimeout(1)
            while time.monotonic() - started < args.socket_timeout + 10:
                try:
                    if trickle_bytes:
                        sock.sendall(b"x")
                    data = sock.recv(65536)  # b"" = closed by the server; bytes = an answer
                    break
                except socket.timeout:
                    continue
                except (ConnectionResetError, BrokenPipeError):
                    data = b""
                    break
            waited = time.monotonic() - started
        check(f"{name}: closed without answer within socket timeout + 10 s", data == b"" and waited < args.socket_timeout + 10,
              f"{'no close' if data is None else f'{len(data)} bytes'} after {waited:.0f} s")

    # A client that aborts (TCP reset) in the middle of the body must not leave a traceback or its address in the log.
    for _ in range(3):
        sock = connect(args)
        sock.sendall(b"POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\ncontent-length: 1000\r\n\r\n{")
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
        sock.close()
    time.sleep(1)

    # Slow clients (one byte per second, body never complete) must not block the model and must be closed in time.
    slow: list[socket.socket] = []
    stop = threading.Event()
    for _ in range(args.max_pending + 1):
        sock = connect(args)
        sock.sendall(b"POST /v1/embeddings HTTP/1.1\r\nhost: probe\r\ncontent-length: 1000\r\n\r\n{")
        slow.append(sock)

    def trickle() -> None:
        while not stop.wait(1):
            for sock in slow:
                try:
                    sock.sendall(b" ")
                except OSError:
                    pass

    threading.Thread(target=trickle, daemon=True).start()
    time.sleep(1.5)
    status, _, _, _ = raw(args, embed_request(["Während langsamer Clients."]), then_probe=False)
    check(f"200 while {len(slow)} slow clients send", status == 200, f"status {status}")
    started = time.monotonic()
    open_ = list(slow)
    while open_ and time.monotonic() - started < args.socket_timeout + 10:
        open_ = [sock for sock in open_ if not closed_by_server(sock, 0.5)]
    stop.set()
    check(f"slow clients closed within socket timeout + 10 s", not open_,
          f"{len(slow) - len(open_)} of {len(slow)} closed after {time.monotonic() - started:.0f} s")
    for sock in slow:
        sock.close()

    if args.busy:
        long_text = "".join(chr(random.randint(0x4E00, 0x9FFF)) for _ in range(3000))  # truncated to 1024 tokens
        results: list[tuple[int | None, dict[str, str]]] = []

        def one() -> None:
            try:  # queued requests wait for the ones before them: about 12 s per request of 2 long texts on 2 CPUs
                got, headers, _, _ = raw(args, embed_request([long_text, long_text]), then_probe=False, timeout=600)
            except OSError as error:
                got, headers = None, {"error": type(error).__name__}
            results.append((got, headers))

        threads = [threading.Thread(target=one) for _ in range(args.max_pending + 3)]
        for thread in threads:
            thread.start()
            time.sleep(0.2)
        for thread in threads:
            thread.join()
        ok = sum(1 for got, _ in results if got == 200)
        busy = [headers for got, headers in results if got == 503]
        check("503 with retry-after above max-pending",
              ok >= 1 and bool(busy) and ok + len(busy) == len(results) and all("retry-after" in h for h in busy),
              f"{ok} x 200, {len(busy)} x 503, {len(results) - ok - len(busy)} other")

    if args.container:
        log = subprocess.run(["docker", "logs", args.container], capture_output=True, text=True, check=False)
        text = log.stdout + log.stderr
        check("log without request data", log.returncode == 0 and MARKER not in text and "GARBAGE" not in text,
              f"{len(text.splitlines())} lines")
        # #743: a closed or aborted connection is one short line; no traceback, no client address (IPv4, IPv6 or a tuple).
        text_no_bind = "\n".join(line for line in text.splitlines() if "listening on" not in line)  # the bind address is no client
        address = re.search(r"\(\s*['\"][0-9a-fA-F:.]+['\"]\s*,\s*\d+|\b\d{1,3}(?:\.\d{1,3}){3}\b(?!\.\d)", text_no_bind)
        check("log without traceback or client address", log.returncode == 0 and "Traceback" not in text and not address,
              f"traceback {'Traceback' in text}, address {address.group(0) if address else None}")

    print("PASS" if not FAILED else f"FAIL ({len(FAILED)}): " + ", ".join(FAILED))
    return 0 if not FAILED else 1


if __name__ == "__main__":
    sys.exit(main())
