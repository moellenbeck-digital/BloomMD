#!/usr/bin/env bash
# Measures the memory of the embedding container under a hard limit (#692).
#
#   measure.sh <name> <platform> <memory> <cpus> <image> [args...]
#   e.g. EMBEDDING_MODEL_DIR=$HOME/.cache/bloommd/bge-m3-int8 \
#        deploy/local/embedding/measure.sh emb-probe linux/amd64 2g 2 bloommd-embedding:local
#
# Needs EMBEDDING_MODEL_DIR (prepared as in deploy/local/embedding/README.md), python3, curl and a free loopback port
# (EMBEDDING_PORT, default 7997). Reads the cgroup v2 counters of the container itself:
#   memory.peak     highest memory.current since start (anon + page cache; this is what the limit enforces)
#   memory.current  now; anon = process memory without page cache (memory.stat)
# Requests: 3 x 16 short German texts (about 110 to 1300 characters), then 16 texts above the token limit (worst case).
# DOCKER_ARGS: extra options for `docker run` (e.g. --entrypoint, -v, -e), split at spaces (no paths with spaces).
# LONG_TIMEOUT (7200 s) for the worst-case request (one text of 1024 tokens takes about 12 min under qemu).
# RUNS (3) short requests; LONG_COUNT (16) texts in the worst case, LONG=0 skips it (slow under emulation). The container is removed at the end; with KEEP=1 it keeps running.
set -euo pipefail
if [ $# -lt 5 ]; then
  echo "usage: measure.sh <name> <platform> <memory> <cpus> <image> [args...]   (see the head of this file)" >&2
  exit 2
fi
name=$1 platform=$2 mem=$3 cpus=$4 image=$5
shift 5
read -ra extra <<<"${DOCKER_ARGS:-}"  # split at spaces only, no glob expansion
: "${EMBEDDING_MODEL_DIR:?EMBEDDING_MODEL_DIR is required}"
port=${EMBEDDING_PORT:-7997}
url="http://127.0.0.1:$port"

ALPINE=alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab
mib() { awk -v b="$1" 'BEGIN { printf "%.0f MiB", b / 1048576 }'; }
# Inside the container first; if that fails (e.g. no emulator for a foreign platform), read the same file from the
# cgroup tree of the Docker host (cgroupfs driver: docker/<id>, systemd driver: system.slice/docker-<id>.scope).
cg() {
  docker exec "$name" cat "/sys/fs/cgroup/$1" 2>/dev/null && return
  local id; id=$(docker inspect -f '{{.Id}}' "$name")
  docker run --rm -v /sys/fs/cgroup:/cg:ro "$ALPINE" sh -c "cat /cg/docker/$id/$1 2>/dev/null || cat /cg/system.slice/docker-$id.scope/$1"
}
anon() { cg memory.stat | awk '$1 == "anon" { print $2 }'; }
now() { python3 -c 'import time; print(time.time())'; }
state() { echo "OOMKilled=$(docker inspect -f '{{.State.OOMKilled}}' "$name") exit=$(docker inspect -f '{{.State.ExitCode}}' "$name")"; }

docker rm -f "$name" >/dev/null 2>&1 || true
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$name" --platform "$platform" --memory="$mem" --memory-swap="$mem" --cpus="$cpus" \
  -p "127.0.0.1:$port:7997" -v "$EMBEDDING_MODEL_DIR:/models/bge-m3-int8:ro" ${extra[@]+"${extra[@]}"} "$image" "$@" >/dev/null

echo "image: $image ($platform), limit $mem, cpus $cpus"
start=$(date +%s)
until curl -fsS "$url/health" >/dev/null 2>&1; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != "true" ]; then
    echo "ABORT: container stopped before ready ($(state))"
    docker logs --tail 15 "$name" 2>&1
    exit 1
  fi
  [ $(( $(date +%s) - start )) -gt 900 ] && { echo "ABORT: not ready after 900 s"; exit 1; }
  sleep 1
done
echo "ready after $(( $(date +%s) - start )) s"
echo "load:  memory.peak $(mib "$(cg memory.peak)")"
sleep 20
echo "idle:  memory.current $(mib "$(cg memory.current)"), anon $(mib "$(anon)") (20 s after ready)"

short=$(python3 -c '
import json
base = "Die semantische Suche findet Karten nach Bedeutung, nicht nur nach Wörtern. Ärzte, Übergänge, Größe. "
print(json.dumps({"model": "BAAI/bge-m3", "input": [f"Text {i}: " + base * (1 + i % 12) for i in range(16)], "encoding_format": "float"}))')
long=$(python3 -c '
import json, random, sys
random.seed(692)
text = lambda: "".join(chr(random.randint(0x4E00, 0x9FFF)) for _ in range(3000))  # 3000 characters, about 1800 tokens, truncated to 1024
print(json.dumps({"model": "BAAI/bge-m3", "input": [text() for _ in range(int(sys.argv[1]))], "encoding_format": "float"}))' "${LONG_COUNT:-16}")
check='import json, math, sys
d = json.load(sys.stdin)
v = [e["embedding"] for e in d["data"]]
tokens = d.get("usage", {}).get("total_tokens")
print(f"{len(v)} vectors, dim {len(v[0])}, norm {math.sqrt(sum(x * x for x in v[0])):.4f}, tokens {tokens}")'

for run in $(seq 1 "${RUNS:-3}"); do
  t0=$(now)
  result=$(curl -fsS -H 'content-type: application/json' -d "$short" "$url/v1/embeddings" | python3 -c "$check")
  echo "16 texts, run $run: $result, $(python3 -c "print(f'{$(now) - $t0:.2f} s')")"
done
echo "after ${RUNS:-3} x 16 texts: memory.peak $(mib "$(cg memory.peak)"), memory.current $(mib "$(cg memory.current)"), anon $(mib "$(anon)")"
if [ "${LONG:-1}" = 1 ]; then
  t0=$(now)
  result=$(curl -fsS -m "${LONG_TIMEOUT:-7200}" -H 'content-type: application/json' -d "$long" "$url/v1/embeddings" | python3 -c "$check")
  echo "${LONG_COUNT:-16} texts at the token limit: $result, $(python3 -c "print(f'{$(now) - $t0:.2f} s')")"
  echo "after worst case: memory.peak $(mib "$(cg memory.peak)"), memory.current $(mib "$(cg memory.current)"), anon $(mib "$(anon)")"
fi
echo "$(state) restarts=$(docker inspect -f '{{.RestartCount}}' "$name")"
