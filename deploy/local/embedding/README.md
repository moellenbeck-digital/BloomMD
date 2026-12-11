# Embedding-Dienst ohne torch (#692)

BGE-M3 int8/ONNX hinter dem OpenAI-kompatiblen `POST /v1/embeddings`, für die semantische Suche
(docs/SEMANTISCHE-SUCHE.md §6.1, W12-4). Ziel: läuft in einem Container mit **2 GiB** Speicher und 2 CPUs.
Der Adapter `packages/core/src/embedding.ts` (PR #711) passt ohne Änderung: Modell-ID `bge-m3-int8:1024`, Dimension 1024.

| Datei | Zweck |
| --- | --- |
| `server.py` | der Dienst: Python-Standardbibliothek + onnxruntime (CPU) + tokenizers + numpy, kein torch |
| `requirements.in` | die drei direkten Pakete (numpy, onnxruntime, tokenizers) mit fester Version |
| `requirements.txt` | daraus erzeugt: alle 20 Pakete mit Version und sha256-Hash; der Build installiert nur diese (`--require-hashes`) |
| `Dockerfile` | `python:3.12-slim-bookworm` (Digest fest), läuft als UID 10001 |
| `compose.yml` | lokaler Start mit den Grenzen des Clusters (2 GiB, 2 CPUs, Root read-only) |
| `measure.sh` | Speichermessung im Container über cgroup v2 (`memory.peak`, `memory.current`, `memory.stat`) |
| `provider-probe.py` | Nachweis der Ursache: lädt das Modell im Infinity-Image mit einem gewählten Provider |
| `http-probe.py` | Test des HTTP-Verhaltens gegen den laufenden Dienst (nur Standardbibliothek, Exit 0 = bestanden) |
| `telemetry-probe.sh` | prüft mit tcpdump, dass der Container keinen Verkehr außer Loopback erzeugt |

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

## Lizenzen und Telemetrie

Lizenzen aller Pakete im Image (aus den Paket-Metadaten, `importlib.metadata`): MIT (onnxruntime, anyio, filelock, h11,
PyYAML, truststore, pip), BSD-3-Clause (numpy, dazu gebündelt 0BSD, MIT, Zlib, CC0-1.0; click, fsspec, httpcore2, httpx2, idna, protobuf), Apache-2.0
(tokenizers, huggingface_hub, hf-xet, flatbuffers), Apache-2.0 OR BSD-2-Clause (packaging), PSF-2.0 (typing_extensions)
und **MPL-2.0 AND MIT** (tqdm, unverändert genutzt). Keine bezahlten Dienste.

**Telemetrie:** onnxruntime 1.32 sendet unter Linux Nutzungsdaten an Microsoft (`mobile.events.data.microsoft.com`,
etwa 9 s nach dem Start, rund 2 KB über TLS). Gemessen mit `tcpdump` im Netz-Namespace des Containers. Das passiert
auch nach `ort.disable_telemetry_events()`. Abschalten lässt es sich nur über die Umgebungsvariable `ORT_DISABLE_TELEMETRY=1`,
gesetzt vor dem Import. Das Dockerfile setzt sie, `server.py` setzt sie zusätzlich selbst. Danach gibt es keine DNS-Anfrage
und keine Verbindung nach außen mehr. Prüfen mit `telemetry-probe.sh <image>` (tcpdump im Netz-Namespace, eine Anfrage,
60 s warten; Exit 0 = kein Verkehr). Der Inhalt der Daten ist nicht geprüft (TLS).
Im Cluster zusätzlich: NetworkPolicy ohne Egress für diesen Dienst. Der Dienst braucht kein Netz nach außen.

## Verhalten des Dienstes

- Ein Text je Modelllauf (kein Padding). Bei dynamischer int8-Quantisierung ändert Padding die Vektoren
  (Kosinus 0,983–0,988 gegen den Einzeltext). Ein Text je Lauf ist deterministisch und auf 2 CPUs schneller als Batch 4.
- CLS-Vektor, L2-normiert (wie BGE-M3 dense). Texte über `EMBEDDING_MAX_TOKENS` (1024) werden abgeschnitten.
- `GET /health`: 200 wenn geladen, sonst 503. `GET /v1/models`. `POST /v1/embeddings` (auch `/embeddings`).
- Das Feld `model` muss fehlen oder `EMBEDDING_SERVED_MODEL_NAME` (`BAAI/bge-m3`) sein; diesen Namen meldet auch
  `/v1/models`, und der Adapter aus #711 schickt ihn. `bge-m3-int8:1024` ist die Modell-ID im Adapter und im Index,
  nicht im Dienst. Nur `encoding_format: float`.
- Grenzen (sonst 413): höchstens `EMBEDDING_MAX_INPUTS` (16) Texte, je Text höchstens `EMBEDDING_MAX_CHARS`
  (16 000) Zeichen, Body höchstens 2 MiB. Ein Chunk hat höchstens 1500 Zeichen (§3.4); die Zeichengrenze hält den
  Tokenizer klein, der den abgeschnittenen Rest eines Textes im Speicher behält. Der Body braucht eine gültige
  `Content-Length` (Ziffern, genau einmal). `Transfer-Encoding` wird mit 411 abgelehnt.
- Jede Fehlerantwort schließt die Verbindung. Ein ungelesener Body wird so nie als nächste Anfrage gelesen.
  Fehlerantworten sind JSON mit festem Text und spiegeln nichts aus der Anfrage.
- Im Log stehen nur Methode (GET/POST, sonst `-`), bekannter Pfad (sonst `-`) und Status, nie Text. Eine
  unlesbare Anfragezeile wird ohne Antwort geschlossen.
- Höchstens `EMBEDDING_MAX_PENDING` (4) Anfragen rechnen oder warten auf das Modell. Weitere bekommen sofort 503 mit
  `Retry-After: 5`. Ein Platz wird erst belegt, wenn der Body ganz angekommen ist. Höchstens `EMBEDDING_MAX_CONNECTIONS` (32) offene Verbindungen; weitere werden sofort geschlossen.
- Frist `EMBEDDING_SOCKET_TIMEOUT` (30 s): Die ganze Anfrage (Anfragezeile, Header und Body) muss in dieser Zeit
  ankommen, sonst wird die Verbindung ohne Antwort geschlossen; das beendet auch Verbindungen im Leerlauf. Ein
  langsamer Client belegt so höchstens eine Verbindung für 30 s, nie das Modell. Bis zu 32 Bodys zu je 2 MiB
  liegen dabei gleichzeitig im Speicher (64 MiB). Viele langsame Clients zusammen können alle 32 Verbindungen
  belegen; dagegen schützt nur das Netz: im Cluster eine NetworkPolicy, die Ingress nur von der App erlaubt.
- Läuft die Frist ab oder bricht der Client die Verbindung ab (auch mit Reset, auch während der Rechnung), beendet der Dienst die
  Anfrage still. Im Log steht nur der Fehlertyp (`connection failed (<Typ>)`, `client closed the connection`), nie die Client-IP
  und nie ein Traceback (#743).
- Schließt der Client die Verbindung, hört der Dienst nach dem laufenden Text auf und gibt das Modell frei.
- Ladefehler beendet den Prozess (Exit 1), damit Kubernetes ihn neu startet.

Variablen: `EMBEDDING_MODEL_DIR` (`/models/bge-m3-int8`), `EMBEDDING_ONNX_FILE` (`onnx/model_quantized.onnx`),
`EMBEDDING_SERVED_MODEL_NAME`, `EMBEDDING_THREADS` (2), `EMBEDDING_MAX_TOKENS` (1024), `EMBEDDING_MAX_INPUTS` (16),
`EMBEDDING_MAX_CHARS` (16000), `EMBEDDING_MAX_BODY_BYTES` (2097152), `EMBEDDING_MAX_PENDING` (4), `EMBEDDING_MAX_CONNECTIONS` (32), `EMBEDDING_SOCKET_TIMEOUT` (30),
`EMBEDDING_HOST` (`0.0.0.0`), `EMBEDDING_PORT` (7997). Fest im Image: `ORT_DISABLE_TELEMETRY=1`.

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

HTTP-Verhalten prüfen (Grenzen, Fehlerantworten ohne Echo, langsame Clients, Warteschlange, Log ohne Text; Exit 0 =
bestanden). Die Prüfung der langsamen Clients enthält Header, die über die Frist tröpfeln, eine abgeschnittene Anfragezeile und
Verbindungsabbrüche mit Reset; danach steht im Log kein Traceback und keine Client-Adresse (#743). Mit kurzer Frist, damit die Prüfung schnell läuft:

```bash
docker build -t bloommd-embedding:local deploy/local/embedding
docker run -d --name emb-http --memory=2g --cpus=2 --read-only --tmpfs /tmp -p 127.0.0.1:7997:7997 \
  -e EMBEDDING_SOCKET_TIMEOUT=5 -v "$EMBEDDING_MODEL_DIR:/models/bge-m3-int8:ro" bloommd-embedding:local
python3 deploy/local/embedding/http-probe.py --socket-timeout 5 --container emb-http --busy
docker rm -f emb-http
```

Für die App (Adapter aus #711, nur Umgebung): `BLOOMMD_EMBEDDING_URL=http://<dienst>:7997`. Empfohlen
`BLOOMMD_EMBEDDING_BATCH_SIZE=4` und `BLOOMMD_EMBEDDING_TIMEOUT_MS=120000`: Auf 2 CPUs braucht ein Text mit 1024 Token
etwa 6,2 s (Zeilen 4 und 5 der Messung: 16 Texte in 99–101 s). 4 solche Texte brauchen rund 25 s, 16 Texte in einer
Anfrage überschreiten die Standard-Zeitgrenze von 30 s deutlich. Bis zu `EMBEDDING_MAX_PENDING` (4) Anfragen warten
nacheinander auf das Modell; die letzte kann also rund 100 s brauchen.

## Messung

```bash
EMBEDDING_MODEL_DIR=$HOME/.cache/bloommd/bge-m3-int8 deploy/local/embedding/measure.sh <name> <plattform> 2g 2 <image>
```

Ablauf: Start bis `/health` 200 → `memory.peak` (Laden) → 20 s später `memory.current` und `anon` (Leerlauf) →
`RUNS` × 16 deutsche Kurztexte → `LONG_COUNT` (16) Texte mit je 3000 CJK-Zeichen (rund 1800 Token, abgeschnitten auf
1024; schlimmster Fall) → `OOMKilled`.
`memory.peak` enthält auch den Page-Cache; das ist der Wert, den das Limit durchsetzt.

Werte vom 07.12.2026 (Zeilen 3–8: Commit `107e5da2`), Mac mit Apple Silicon, Docker Desktop (VM 8 GiB). `amd64` =
qemu-Emulation (siehe Grenzen). `current`/`anon` = `memory.current` / `anon` aus `memory.stat`. Worst-Case = Texte mit
je 3000 CJK-Zeichen, abgeschnitten auf genau 1024 Token (`tokens` in der Antwort = Anzahl × 1024).

| # | Image, Plattform, Limit | Laden `memory.peak` | Leerlauf current / anon | 16 Kurztexte (2116 Token) | danach current / anon | Worst-Case | danach current / anon | OOM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Infinity, nur Laden mit OpenVINO-Provider, amd64, 3 GiB | – | – | – | – | – | – | **ja**, Exit 137 beim Laden |
| 2 | Infinity, nur Laden mit CPU-Provider, amd64, 3 GiB | 1476 MiB | – | – | – | – | – | nein |
| 3 | dieser Dienst, arm64 nativ, 2 GiB | 1389 MiB¹ | 872 / 860 MiB | 3 × je 5,0 s | 903 / 890 MiB | 16 × 1024 Token, 97 s | 1044 / 1031 MiB | nein |
| 4 | dieser Dienst, arm64 nativ, **1,5 GiB** | 1536 MiB¹ | 914 / 860 MiB | 5,3 s | 944 / 889 MiB | 16 × 1024 Token, 99 s | 1087 / 1031 MiB | nein |
| 5 | dieser Dienst, arm64 nativ, **1,25 GiB** | 1280 MiB¹ | 865 / 860 MiB | 5,1 s | 894 / 889 MiB | 16 × 1024 Token, 101 s | 1035 / 1031 MiB | nein |
| 6 | dieser Dienst, **amd64**, 2 GiB | 1714 MiB¹ | 1000 / 959 MiB | 316 s (Emulation) | 1038 / 994 MiB | 4 × 1024 Token, 911 s (Emulation) | 1175 / 1131 MiB | nein |
| 7 | `server.py` im Infinity-Image (Variante A), **amd64**, 2 GiB | 1804 MiB¹ | 1030 / 952 MiB | 314 s (Emulation) | 1067 / 987 MiB | 2 × 1024 Token, 449 s (Emulation) | 1205 / 1123 MiB | nein |
| 8 | wie 7, **1,5 GiB** | 1536 MiB¹ | 958 / 955 MiB | 323 s (Emulation) | 991 / 987 MiB | 2 × 1024 Token, 443 s (Emulation) | 1129 / 1124 MiB | nein |

¹ `memory.peak` enthält den Page-Cache der Modelldatei (570 MB) und schwankt deshalb von Lauf zu Lauf (arm64 mit
2 GiB: 1157–1670 MiB in verschiedenen Läufen am selben Tag). Ist der Cache beim Start kalt, füllt das Lesen das Limit
bis zum Rand; der Kernel gibt den Cache dann frei, statt den Prozess zu beenden (Zeilen 4, 5 und 8: Spitze = Limit,
kein OOM). Bedarf im Betrieb ≈ `anon` + wenige 10 MiB (Kernel-Speicher, gemappte Bibliotheken, `/tmp`): höchstens
rund 1,1 GiB (amd64, Zeile 6: 1131 MiB) bei Texten wie im Worst-Case der Tabelle (3000 Zeichen). Texte an der
Zeichengrenze brauchen mehr, weil der Tokenizer den abgeschnittenen Rest behält: 16 Texte mit je 16 000 Zeichen
(16 × 1024 Token), je frischer Container, arm64, 2 GiB: `anon` danach 1189 MiB (lateinisch) bzw. 1205 MiB (CJK),
kein OOM (Prüfung #717 an `6c434fee`). Bedarf im Betrieb damit höchstens rund 1,2 GiB (arm64). amd64 lag in der
Tabelle rund 100 MiB über arm64; an der Zeichengrenze also geschätzt rund 1,3 GiB (nicht gemessen), weiter klar unter
2 GiB. Ohne Zeichengrenze hob ein einzelner Text mit 2 MiB `anon` auf rund 1,16 GiB (Review #717).
Der Dienst lädt auch mit 1,25 GiB Limit ohne OOM (Zeile 5: Spitze = Limit, der Kernel gibt den Page-Cache frei).
Unter qemu zählt der Speicher des Emulators mit.

Befehle (`M=$HOME/.cache/bloommd/bge-m3-int8`, `EMBEDDING_MODEL_DIR=$M`, Image A = Infinity-Image mit Digest aus `provider-probe.py`):

| # | Befehl |
| --- | --- |
| 1, 2 | Kopf von `provider-probe.py`, Argument `OpenVINOExecutionProvider` bzw. `CPUExecutionProvider` |
| 3 | `docker build -t bloommd-embedding:local deploy/local/embedding && measure.sh emb linux/arm64 2g 2 bloommd-embedding:local` |
| 4, 5 | `RUNS=1 measure.sh emb linux/arm64 1536m 2 bloommd-embedding:local` bzw. `1280m` |
| 6 | `docker buildx build --platform linux/amd64 --load -t bloommd-embedding:amd64 deploy/local/embedding && RUNS=1 LONG_COUNT=4 measure.sh emb linux/amd64 2g 2 bloommd-embedding:amd64` |
| 7 | `RUNS=1 LONG_COUNT=2 DOCKER_ARGS="--entrypoint /app/.venv/bin/python -v $PWD/deploy/local/embedding/server.py:/srv/server.py:ro -e EMBEDDING_THREADS=2 -e OMP_NUM_THREADS=2 -e MALLOC_ARENA_MAX=2 -e PYTHONDONTWRITEBYTECODE=1" measure.sh emb linux/amd64 2g 2 <Image A> /srv/server.py` |
| 8 | wie 7 mit `1536m` |

amd64 auf einem arm64-Rechner: vorher
`docker run --privileged --rm tonistiigi/binfmt@sha256:400a4873b838d1b89194d982c45e5fb3cda4593fbfd7e08a02e76b03b21166f0 --install amd64`.

## Grenzen

- Gemessen auf einem Mac (Apple Silicon, Docker Desktop). Der Cluster-Knoten ist amd64 (das Infinity-Image gibt es nur
  für amd64). amd64 lief hier unter qemu-Emulation: Speicherwerte sind aussagekräftig, Zeiten nicht (35- bis 60-mal langsamer). Deshalb auf amd64 nur 4 bzw. 2
  Texte am Tokenlimit. Annahme, auf amd64 nicht mit 16 Texten gemessen: Der Speicher hängt kaum von der Zahl der Texte
  ab, weil der Dienst einen Text je Lauf rechnet.
- Nicht im Cluster gemessen. Ausrollen macht der BloomMD-CoS (Deployment-Wunsch in #692).
- Telemetrie: Ohne `ORT_DISABLE_TELEMETRY=1` sendet onnxruntime Daten an Microsoft (siehe oben). `server.py` setzt die
  Variable vor dem Import selbst, also auch in Variante A (geprüft: Image ohne die Variable, nur `server.py`, kein
  Verkehr nach außen). Andere Prozesse mit onnxruntime im selben Container schützt das nicht. Im Cluster: NetworkPolicy
  ohne Egress.
- Vektoren: Dieser Dienst rechnet einen Text je Lauf mit `ORT_ENABLE_BASIC`. Infinity rechnet im Batch mit Padding und
  anderer Optimierung; die Vektoren weichen ab (Kosinus um 0,98). Beide nicht in einem Index mischen, auch wenn die
  Modell-ID gleich ist. Das Compose-Profil `embedding` aus #711 nutzte bis #740 Infinity; seither startet es diesen Dienst.
- Kein Vergleich der Suchqualität gegen das fp32-Modell; die Vektoren entsprechen der int8-Datei, die auch #711 nutzt.
