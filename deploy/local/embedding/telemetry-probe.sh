#!/usr/bin/env bash
# Checks that the embedding container sends nothing out of the container (#692): records DNS and TCP in the network
# namespace of the container from before its start, sends one request, waits 60 s.
#
#   telemetry-probe.sh <image> [docker-run-args...]
#   e.g. EMBEDDING_MODEL_DIR=$HOME/.cache/bloommd/bge-m3-int8 deploy/local/embedding/telemetry-probe.sh bloommd-embedding:local
#   control: ... telemetry-probe.sh <image> -e ORT_DISABLE_TELEMETRY= (server.py still sets it; remove both to see the traffic)
#
# Needs EMBEDDING_MODEL_DIR and the image nicolaka/netshoot (tcpdump). Exit 0 = no traffic out, 1 = traffic out.
set -euo pipefail
if [ $# -lt 1 ]; then echo "usage: telemetry-probe.sh <image> [docker-run-args...]" >&2; exit 2; fi
: "${EMBEDDING_MODEL_DIR:?EMBEDDING_MODEL_DIR is required}"
image=$1; shift
NETSHOOT=${NETSHOOT:-nicolaka/netshoot@sha256:7c6d613e96cbd29bc74f2d1d35035eeb2ec5e7b1cfbbc3277bd697bc3db7b40a}
out=$(mktemp)
trap 'docker rm -f emb-probe emb-probe-ns >/dev/null 2>&1 || true; rm -f "$out"' EXIT
docker rm -f emb-probe emb-probe-ns >/dev/null 2>&1 || true
docker run -d --name emb-probe-ns "$NETSHOOT" sleep 600 >/dev/null
docker exec emb-probe-ns timeout 100 tcpdump -n -l -i any 'udp port 53 or tcp' >"$out" 2>&1 &
sleep 3
docker run -d --name emb-probe --net container:emb-probe-ns --memory=2g --cpus=2 \
  -v "$EMBEDDING_MODEL_DIR:/models/bge-m3-int8:ro" "$@" "$image" >/dev/null
sleep 10
docker exec emb-probe python -c 'import json, urllib.request
r = urllib.request.Request("http://127.0.0.1:7997/v1/embeddings", data=json.dumps({"input": ["Hallo Welt"]}).encode(), headers={"content-type": "application/json"})
print("request ok, dim", len(json.load(urllib.request.urlopen(r))["data"][0]["embedding"]))'
sleep 60
docker stop -t 10 emb-probe >/dev/null
wait
dns=$(grep -cE '\.53: .* (A|AAAA)\? ' "$out" || true)
syn=$(grep -E ' IP6? ' "$out" | grep -E 'Flags \[S\]' | grep -vcE ' (127\.0\.0\.1|::1)\.' || true)
echo "DNS queries: $dns, TCP connections out: $syn"
grep -E '(A|AAAA)\? |Flags \[S\]' "$out" | grep -vE ' (127\.0\.0\.1|::1)\.' | head -5 || true
[ "$dns" = 0 ] && [ "$syn" = 0 ]
