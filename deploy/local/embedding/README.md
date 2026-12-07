# Embedding-Dienst ohne torch (#692)

BGE-M3 int8/ONNX hinter dem OpenAI-kompatiblen `POST /v1/embeddings`, für die semantische Suche
(docs/SEMANTISCHE-SUCHE.md §6.1, W12-4). Ziel: läuft in einem Container mit **2 GiB** Speicher und 2 CPUs.
Der Adapter `packages/core/src/embedding.ts` (PR #711) passt ohne Änderung: Modell-ID `bge-m3-int8:1024`, Dimension 1024.

| Datei | Zweck |
| --- | --- |
| `server.py` | der Dienst: Python-Standardbibliothek + onnxruntime (CPU) + tokenizers + numpy, kein torch |
| `requirements.txt` | drei Pakete mit fester Version, Lizenzen MIT / Apache-2.0 / BSD-3-Clause |
| `Dockerfile` | `python:3.12-slim-bookworm` (Digest fest), läuft als UID 10001 |
| `compose.yml` | lokaler Start mit den Grenzen des Clusters (2 GiB, 2 CPUs, Root read-only) |
| `measure.sh` | Speichermessung im Container über cgroup v2 (`memory.peak`, `memory.current`, `memory.stat`) |
| `provider-probe.py` | Nachweis der Ursache: lädt das Modell im Infinity-Image mit einem gewählten Provider |

## Ursache des OOM

Das Infinity-Image (`michaelf34/infinity:0.0.80-cpu`) enthält `onnxruntime-openvino`. Infinity wählt auf CPU den
`OpenVINOExecutionProvider`, sobald er da ist (`infinity_emb/transformer/utils_optimum.py`, `device_to_onnx`). OpenVINO
übersetzt das int8-Modell beim Laden neu und braucht dabei mehr als 3 GiB. Im Container mit `--memory=3g` wird der
Prozess beim Laden beendet (`OOMKilled=true`, Exit 137). Dasselbe Modell mit dem `CPUExecutionProvider` lädt im selben
Image mit `memory.peak` 1476 MiB. Außerhalb eines Containers fällt das nicht auf, weil dort kein hartes Limit gilt.

Weitere Speichertreiber, die der Dienst hier vermeidet:

- Das Infinity-Image bringt torch, optimum und transformers mit; für ein ONNX-Modell braucht man sie nicht.
- Ohne die Speicher-Arena von onnxruntime zerfasert glibc-malloc bei langen Texten den Heap (+1,1 GiB bei 512 Token,
  OOM bei 2 GiB). Deshalb: Arena und Memory-Pattern an, `MALLOC_ARENA_MAX=2`, nach dem Laden `malloc_trim`.
- Die Modelldatei (570 MB) bleibt sonst im Page-Cache des Containers und zählt gegen das Limit. Nach dem Laden gibt
  `posix_fadvise(DONTNEED)` diese Seiten frei.
- Der Container sieht alle CPUs des Knotens; ohne feste Threadzahl legt onnxruntime je CPU einen Thread mit eigenem Puffer an.

## Verhalten des Dienstes

- Ein Text je Modelllauf (kein Padding). Bei dynamischer int8-Quantisierung ändert Padding die Vektoren
  (Kosinus 0,983–0,988 gegen den Einzeltext). Ein Text je Lauf ist deterministisch und auf 2 CPUs schneller als Batch 4.
- CLS-Vektor, L2-normiert (wie BGE-M3 dense). Texte über `EMBEDDING_MAX_TOKENS` (1024) werden abgeschnitten.
- `GET /health`: 200 wenn geladen, sonst 503. `GET /v1/models`. `POST /v1/embeddings` (auch `/embeddings`).
- Das Feld `model` muss fehlen oder `EMBEDDING_SERVED_MODEL_NAME` (`BAAI/bge-m3`) sein. Nur `encoding_format: float`.
- Grenzen: höchstens `EMBEDDING_MAX_INPUTS` (64) Texte, Body höchstens 2 MiB. Im Log stehen nur Methode und Pfad, nie Text.
- Ladefehler beendet den Prozess (Exit 1), damit Kubernetes ihn neu startet.

Variablen: `EMBEDDING_MODEL_DIR` (`/models/bge-m3-int8`), `EMBEDDING_ONNX_FILE` (`onnx/model_quantized.onnx`),
`EMBEDDING_SERVED_MODEL_NAME`, `EMBEDDING_THREADS` (2), `EMBEDDING_MAX_TOKENS`, `EMBEDDING_MAX_INPUTS`,
`EMBEDDING_MAX_BODY_BYTES`, `EMBEDDING_HOST` (`0.0.0.0`), `EMBEDDING_PORT` (7997).

## Modell vorbereiten

Einmal, dann read-only einhängen. Der Container lädt nichts nach. Lizenz des Modells: MIT (BAAI/bge-m3).

```bash
M=$HOME/.cache/bloommd/bge-m3-int8; mkdir -p "$M/onnx"
B=https://huggingface.co/Xenova/bge-m3/resolve/4de13258303883538bd53b696b452bf8099f0858
for f in config.json tokenizer.json tokenizer_config.json special_tokens_map.json; do curl -fsSL -o "$M/$f" "$B/$f"; done
curl -fsSL -o "$M/onnx/model_quantized.onnx" "$B/onnx/model_quantized.onnx"
echo "0826f8c1ab9edf1801db86c61919d4d108e8bfc0b809ec823ad366882ff0b77d  $M/onnx/model_quantized.onnx" | shasum -a 256 -c -
```

## Starten und prüfen

```bash
export EMBEDDING_MODEL_DIR=$HOME/.cache/bloommd/bge-m3-int8
docker compose -f deploy/local/embedding/compose.yml up -d --build
curl -fsS http://127.0.0.1:7997/health
BLOOMMD_EMBEDDING_URL=http://127.0.0.1:7997 bun run pilot:embedding-probe   # Befehl aus PR #711
```

Für die App (Adapter aus #711, nur Umgebung): `BLOOMMD_EMBEDDING_URL=http://<dienst>:7997`. Empfohlen
`BLOOMMD_EMBEDDING_BATCH_SIZE=4` und `BLOOMMD_EMBEDDING_TIMEOUT_MS=60000`: Auf 2 CPUs braucht ein Text mit rund 1000 Token
etwa 5 s (Zeile 4 der Messung: 16 Texte in 84 s); 16 solche Texte in einer Anfrage überschreiten die Standard-Zeitgrenze
von 30 s, 4 Texte brauchen rund 21 s.

## Messung

```bash
EMBEDDING_MODEL_DIR=$HOME/.cache/bloommd/bge-m3-int8 deploy/local/embedding/measure.sh <name> <plattform> 2g 2 <image>
```

Ablauf: Start bis `/health` 200 → `memory.peak` (Laden) → 20 s später `memory.current` und `anon` (Leerlauf) →
`RUNS` × 16 deutsche Kurztexte → 16 Texte mit je 1500 CJK-Zeichen (über 1024 Token, schlimmster Fall) → `OOMKilled`.
`memory.peak` enthält auch den Page-Cache; das ist der Wert, den das Limit durchsetzt.

Werte vom 07.12.2026, Mac mit Apple Silicon, Docker Desktop (VM 8 GiB). `amd64` = qemu-Emulation (siehe Grenzen).
`current`/`anon` = `memory.current` / `anon` aus `memory.stat`. Worst-Case = 1500 CJK-Zeichen je Text, abgeschnitten auf 1024 Token.

| # | Image, Plattform, Limit | Laden `memory.peak` | Leerlauf current / anon | 16 Kurztexte (2116 Token) | danach current / anon | Worst-Case | danach current / anon | OOM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Infinity, nur Laden mit OpenVINO-Provider, amd64, 3 GiB | – | – | – | – | – | – | **ja**, Exit 137 beim Laden |
| 2 | Infinity, nur Laden mit CPU-Provider, amd64, 3 GiB | 1476 MiB | – | – | – | – | – | nein |
| 3 | dieser Dienst, arm64 nativ, 2 GiB | 1157 MiB | 898 / 861 MiB | 3 × je 5,1–5,3 s | 930 / 891 MiB | 16 × 918 Token | 1040 / 1017 MiB | nein |
| 4 | dieser Dienst, arm64 nativ, **1,5 GiB** | 1536 MiB¹ | 866 / 861 MiB | 5,4 s | 894 / 889 MiB | 16 × 918 Token, 84 s | 1022 / 1017 MiB | nein |
| 5 | dieser Dienst, arm64 nativ, **1,25 GiB** | 1280 MiB¹ | 865 / 861 MiB | 5,4 s | 894 / 890 MiB | 16 × 918 Token, 84 s | 1021 / 1016 MiB | nein |
| 6 | dieser Dienst, **amd64**, 2 GiB | 1824 MiB¹ | 1052 / 977 MiB | 328 s (Emulation) | 1089 / 1010 MiB | 2 × 899 Token | 1198 / 1118 MiB | nein |
| 7 | `server.py` im Infinity-Image (Variante A), **amd64**, 2 GiB | 1804 MiB¹ | 1029 / 952 MiB | 319 s (Emulation) | 1047 / 984 MiB | 1 × 896 Token | 1155 / 1091 MiB | nein |
| 8 | wie 7, **1,5 GiB** | 1536 MiB¹ | 954 / 950 MiB | 313 s (Emulation) | 991 / 986 MiB | nicht gemessen | – | nein |

¹ `memory.peak` enthält den Page-Cache der Modelldatei (570 MB). Ist er beim Start kalt, füllt das Lesen das Limit bis
zum Rand; der Kernel gibt den Cache dann frei, statt den Prozess zu beenden (Zeilen 4 und 5: Spitze = Limit, kein OOM).
Der echte Bedarf ist `anon`: höchstens rund 1,1 GiB (amd64) im schlimmsten Fall.

Befehle (`M=$HOME/.cache/bloommd/bge-m3-int8`, `EMBEDDING_MODEL_DIR=$M`, Image A = Infinity-Image mit Digest aus `provider-probe.py`):

| # | Befehl |
| --- | --- |
| 1, 2 | Kopf von `provider-probe.py`, Argument `OpenVINOExecutionProvider` bzw. `CPUExecutionProvider` |
| 3 | `docker build -t bloommd-embedding:local deploy/local/embedding && measure.sh emb linux/arm64 2g 2 bloommd-embedding:local` |
| 4, 5 | `RUNS=1 measure.sh emb linux/arm64 1536m 2 bloommd-embedding:local` bzw. `1280m` |
| 6 | `docker buildx build --platform linux/amd64 --load -t bloommd-embedding:amd64 deploy/local/embedding && RUNS=1 LONG_COUNT=2 measure.sh emb linux/amd64 2g 2 bloommd-embedding:amd64` |
| 7 | `RUNS=1 LONG_COUNT=1 DOCKER_ARGS="--entrypoint /app/.venv/bin/python -v $PWD/deploy/local/embedding/server.py:/srv/server.py:ro -e EMBEDDING_THREADS=2 -e OMP_NUM_THREADS=2 -e MALLOC_ARENA_MAX=2 -e PYTHONDONTWRITEBYTECODE=1" measure.sh emb linux/amd64 2g 2 <Image A> /srv/server.py` |
| 8 | wie 7 mit `LONG=0` und `1536m` |

amd64 auf einem arm64-Rechner: vorher `docker run --privileged --rm tonistiigi/binfmt --install amd64`.

## Grenzen

- Gemessen auf einem Mac (Apple Silicon, Docker Desktop). Der Cluster-Knoten ist amd64 (das Infinity-Image gibt es nur
  für amd64). amd64 lief hier unter qemu-Emulation: Speicherwerte sind aussagekräftig, Zeiten nicht (etwa 60-mal langsamer).
- Nicht im Cluster gemessen. Ausrollen macht der BloomMD-CoS (Deployment-Wunsch in #692).
- Kein Vergleich der Suchqualität gegen das fp32-Modell; die Vektoren entsprechen der int8-Datei, die auch #711 nutzt.
