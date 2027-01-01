#!/usr/bin/env python3
"""Bewerter für die Kalibrierprobe (Ticket #815, Stufe 1): schreibt je Kandidat eine Matrix für `kalibrierprobe.ts`.

Ein Prozess je Kandidat, damit der Spitzen-RAM (RSS-Spitze, `ru_maxrss`) dem Kandidaten gehört. Nur onnxruntime (CPU),
tokenizers und numpy wie der Embedding-Dienst (`deploy/local/embedding/server.py`): kein torch. Eingabe ist die Datei aus
`bun scripts/pilot/kalibrierprobe.ts --eingabe <datei>` (Korpus und die 46 Kalibrierfragen KP/KN, sonst nichts: E9).
Es werden keine Abnahmefragen gelesen. Ausgabe: `<aus>` mit `{kandidat, beschreibung, spitzenRamMiB, latenzMs, werte}`;
die Werte bleiben in der Datei (F9), auf stdout steht nur eine Zeile ohne Werte.

Aufruf:
  python3 -I bewerte.py --modelle <verzeichnis> --eingabe eingabe.json --aus matrix.json --kandidat <name>

Kandidaten (jeder Vorgabewert ist vorab festgelegt, nichts wird an den KN nachgestellt):
  bge-m3                      Referenz: BGE-M3 int8, CLS, L2, Kosinus (wie der Dienst; muss „kein τ“ aus #689 bestätigen)
  qwen3-emb                   a) Qwen3-Embedding-0.6B int8, Anweisung für die Frage, letzter Token, L2, Kosinus
  qwen3-emb-ohne-anweisung    a) dasselbe ohne Anweisung (Vergleichsvariante)
  bge-m3+reranker             b) BGE-M3 liefert die Kandidatenliste (hier alle Chunks, der Korpus hat 13), bge-reranker-v2-m3
                              int8 bewertet Frage und Chunk gemeinsam; Wert ist der Logit
  bge-m3+lexik+reranker       d) lockere lexikalische Vorauswahl (gemeinsames Inhaltswort-Präfix von 4 Zeichen), der Reranker
                              prüft nur diese Chunks; alle anderen sind keine Kandidaten (null)
  bge-m3+lexik3+reranker      d) wie zuvor, aber lockerer: mindestens zwei gemeinsame Zeichen-Trigramme von Inhaltswörtern
  umformung-hyde              c) lokales LLM formt die Frage in einen Aussagesatz (Vorgabe „hyde“), BGE-M3 bettet ihn ein
  umformung-schlagwort        c) lokales LLM formt die Frage in Schlagwörter (Vorgabe „schlagwort“), BGE-M3 bettet sie ein
"""
import argparse
import json
import os
import re
import resource
import time
import unicodedata

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
os.environ.setdefault("MALLOC_ARENA_MAX", "2")

import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402
from tokenizers import Tokenizer  # noqa: E402

THREADS = 2  # wie EMBEDDING_THREADS im Dienst (2 CPUs)


def sitzung(pfad: str) -> "ort.InferenceSession":
    opt = ort.SessionOptions()
    opt.intra_op_num_threads = THREADS
    opt.inter_op_num_threads = 1
    opt.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    # wie der Dienst: ORT_ENABLE_ALL würde die int8-Operatoren verschmelzen und andere Vektoren liefern
    opt.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    opt.add_session_config_entry("session.intra_op.allow_spinning", "0")
    return ort.InferenceSession(pfad, opt, providers=["CPUExecutionProvider"])


def tokenizer(pfad: str, maximal: int = 1024) -> Tokenizer:
    t = Tokenizer.from_file(pfad)
    t.enable_truncation(max_length=maximal)
    t.no_padding()
    return t


def l2(v: np.ndarray) -> np.ndarray:
    return v / max(float(np.linalg.norm(v)), 1e-12)


class BgeM3:
    def __init__(self, wurzel: str):
        self.tok = tokenizer(f"{wurzel}/bge-m3/tokenizer.json")
        self.s = sitzung(f"{wurzel}/bge-m3/onnx/model_quantized.onnx")

    def einbetten(self, text: str) -> np.ndarray:
        ids = np.asarray([self.tok.encode(text).ids], dtype=np.int64)
        h = self.s.run(["last_hidden_state"], {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0]
        return l2(h[0, 0, :].astype(np.float32))


class Qwen3Emb:
    def __init__(self, wurzel: str):
        self.tok = tokenizer(f"{wurzel}/qwen3emb/tokenizer.json", 8192)
        self.s = sitzung(f"{wurzel}/qwen3emb/onnx/model_quantized.onnx")
        self.kv = [i for i in self.s.get_inputs() if i.name.startswith("past_key_values")]

    def einbetten(self, text: str) -> np.ndarray:
        ids = np.asarray([self.tok.encode(text).ids], dtype=np.int64)  # der Tokenizer hängt <|endoftext|> an
        n = ids.shape[1]
        feeds = {"input_ids": ids, "attention_mask": np.ones((1, n), dtype=np.int64), "position_ids": np.arange(n, dtype=np.int64)[None, :]}
        for i in self.kv:
            feeds[i.name] = np.zeros((1, i.shape[1], 0, i.shape[3]), dtype=np.float32)
        h = self.s.run(["last_hidden_state"], feeds)[0]
        return l2(h[0, -1, :].astype(np.float32))  # Pooling: letzter Token (Modellkarte)


ANWEISUNG = "Given a question, retrieve the passage that answers it"


class Reranker:
    def __init__(self, wurzel: str):
        self.tok = tokenizer(f"{wurzel}/rerank/tokenizer.json", 1024)
        self.s = sitzung(f"{wurzel}/rerank/onnx/model_quantized.onnx")

    def logit(self, frage: str, chunk: str) -> float:
        e = self.tok.encode(frage, chunk)
        ids = np.asarray([e.ids], dtype=np.int64)
        return float(self.s.run(["logits"], {"input_ids": ids, "attention_mask": np.ones_like(ids)})[0].reshape(-1)[0])


class Llm:
    """Greedy-Erzeugung mit einem Qwen3-ONNX-Modell (int8, ohne Denkphase)."""

    def __init__(self, wurzel: str, ordner: str):
        self.tok = tokenizer(f"{wurzel}/{ordner}/tokenizer.json", 4096)
        self.s = sitzung(f"{wurzel}/{ordner}/onnx/model_quantized.onnx")
        self.kv = [i for i in self.s.get_inputs() if i.name.startswith("past_key_values")]
        self.ende = {self.tok.token_to_id("<|im_end|>"), self.tok.token_to_id("<|endoftext|>")}

    def antwort(self, nutzer: str, maximal: int = 48) -> str:
        prompt = f"<|im_start|>user\n{nutzer}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"
        ids = self.tok.encode(prompt).ids
        past = {i.name: np.zeros((1, i.shape[1], 0, i.shape[3]), dtype=np.float32) for i in self.kv}
        neu, eingabe, lang = [], ids, 0
        for _ in range(maximal):
            n = len(eingabe)
            feeds = {"input_ids": np.asarray([eingabe], dtype=np.int64), "attention_mask": np.ones((1, lang + n), dtype=np.int64), "position_ids": np.arange(lang, lang + n, dtype=np.int64)[None, :], **past}
            out = self.s.run(None, feeds)
            namen = [o.name for o in self.s.get_outputs()]
            logits = out[namen.index("logits")]
            past = {n_.replace("present", "past_key_values"): v for n_, v in zip(namen, out) if n_.startswith("present")}
            lang += n
            nxt = int(np.argmax(logits[0, -1, :]))
            if nxt in self.ende:
                break
            neu.append(nxt)
            eingabe = [nxt]
        return self.tok.decode(neu).strip()


UMFORMUNG = {
    "hyde": "Schreibe einen kurzen Satz (höchstens 25 Wörter), wie er in einem internen Firmenhandbuch stehen könnte und die folgende Frage beantwortet. Antworte in der Sprache der Frage. Gib nur den Satz aus.\nFrage: {frage}",
    "schlagwort": "Nenne die drei bis fünf wichtigsten Schlagwörter, nach denen man in einem internen Firmenhandbuch für diese Frage suchen würde. Antworte in der Sprache der Frage. Gib nur die Schlagwörter durch Komma getrennt aus.\nFrage: {frage}",
}


def inhaltswoerter(text: str) -> list[str]:
    return [w for w in re.findall(r"[^\W\d_]+", unicodedata.normalize("NFC", text).lower()) if len(w) >= 5]


def lexikalisch(frage: str, chunk: str) -> bool:
    """Locker: ein Inhaltswort der Frage teilt einen Anfang von 4 Zeichen mit einem Inhaltswort des Chunks."""
    anfang = {w[:4] for w in inhaltswoerter(chunk)}
    return any(w[:4] in anfang for w in inhaltswoerter(frage))


def trigramme(text: str) -> set[str]:
    return {w[i : i + 3] for w in inhaltswoerter(text) for i in range(len(w) - 2)}


def lexikalisch3(frage: str, chunk: str) -> bool:
    """Lockerer: mindestens zwei gemeinsame Zeichen-Trigramme von Inhaltswörtern (Frage und Chunk)."""
    return len(trigramme(frage) & trigramme(chunk)) >= 2


def umformen(llm: "Llm", kandidat: str, frage: dict, cache: str) -> str:
    """Umformung je Frage, nach jeder Frage zwischengespeichert: ein abgebrochener Lauf setzt dort fort."""
    stand = json.load(open(cache, encoding="utf8")) if os.path.exists(cache) else {}
    if frage["id"] not in stand:
        stand[frage["id"]] = llm.antwort(UMFORMUNG[kandidat.split("-")[1]].format(frage=frage["text"])) or frage["text"]
        json.dump(stand, open(cache, "w", encoding="utf8"), ensure_ascii=False)
    return stand[frage["id"]]


def main() -> None:
    a = argparse.ArgumentParser()
    a.add_argument("--modelle", required=True)
    a.add_argument("--eingabe", required=True)
    a.add_argument("--aus", required=True)
    a.add_argument("--kandidat", required=True)
    a.add_argument("--llm", default="qwen3-llm", help="Ordner des LLM unter --modelle (für umformung-*)")
    args = a.parse_args()
    d = json.load(open(args.eingabe, encoding="utf8"))
    chunks, fragen = d["chunks"], d["fragen"]
    k = args.kandidat
    t0 = time.perf_counter()
    werte: dict[str, list] = {}
    dauer: list[float] = []
    beschreibung = ""
    if k in ("bge-m3", "umformung-hyde", "umformung-schlagwort"):
        m = BgeM3(args.modelle)
        llm = Llm(args.modelle, args.llm) if k.startswith("umformung") else None
        beschreibung = "BGE-M3 int8 (Xenova/bge-m3 model_quantized.onnx), CLS, L2, Kosinus" + (f"; Anfrage zuvor vom lokalen LLM ({args.llm}, int8, Greedy, höchstens 48 Token) im Modus {k.split('-')[1]} umgeformt" if llm else "")
        ladezeit = time.perf_counter() - t0
        vek = [m.einbetten(c["text"]) for c in chunks]
        for f in fragen:
            s = time.perf_counter()
            text = f["text"] if llm is None else umformen(llm, k, f, args.aus + ".cache")
            q = m.einbetten(text)
            werte[f["id"]] = [float(q @ v) for v in vek]
            dauer.append((time.perf_counter() - s) * 1000)
    elif k in ("qwen3-emb", "qwen3-emb-ohne-anweisung"):
        m = Qwen3Emb(args.modelle)
        mit = k == "qwen3-emb"
        beschreibung = "Qwen3-Embedding-0.6B int8 (onnx-community/Qwen3-Embedding-0.6B-ONNX model_quantized.onnx), letzter Token, L2, Kosinus; " + (f"Frage mit Anweisung „{ANWEISUNG}“" if mit else "ohne Anweisung")
        ladezeit = time.perf_counter() - t0
        vek = [m.einbetten(c["text"]) for c in chunks]
        for f in fragen:
            s = time.perf_counter()
            q = m.einbetten(f"Instruct: {ANWEISUNG}\nQuery:{f['text']}" if mit else f["text"])
            werte[f["id"]] = [float(q @ v) for v in vek]
            dauer.append((time.perf_counter() - s) * 1000)
    elif k in ("bge-m3+reranker", "bge-m3+lexik+reranker", "bge-m3+lexik3+reranker"):
        m, r = BgeM3(args.modelle), Reranker(args.modelle)
        lex = "lexik" in k
        vorauswahl = lexikalisch3 if "lexik3" in k else lexikalisch
        beschreibung = "BGE-M3 int8 als erste Stufe (Kandidatenliste: alle 13 Chunks, der Korpus ist kleiner als die Liste von 20–50) und bge-reranker-v2-m3 int8 (onnx-community/bge-reranker-v2-m3-ONNX model_quantized.onnx) als zweite Stufe; Wert ist der Logit" + (("; Vorauswahl lexikalischer Treffer (" + ("mindestens zwei gemeinsame Zeichen-Trigramme" if "lexik3" in k else "Inhaltswort-Anfang, 4 Zeichen") + "), nur diese prüft der Reranker") if lex else "")
        ladezeit = time.perf_counter() - t0
        vek = [m.einbetten(c["text"]) for c in chunks]
        for f in fragen:
            s = time.perf_counter()
            q = m.einbetten(f["text"])
            rang = sorted(range(len(chunks)), key=lambda i: -float(q @ vek[i]))[:20]  # erste Stufe
            zeile: list = [None] * len(chunks)
            for i in rang:
                if lex and not vorauswahl(f["text"], chunks[i]["text"]):
                    continue
                zeile[i] = r.logit(f["text"], chunks[i]["text"])
            werte[f["id"]] = zeile
            dauer.append((time.perf_counter() - s) * 1000)
    else:
        raise SystemExit(f"Unbekannter Kandidat: {k}")
    ram = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024  # KiB → MiB
    json.dump({"kandidat": k, "beschreibung": beschreibung, "spitzenRamMiB": round(ram, 1), "latenzMs": round(float(np.median(dauer)), 1), "ladezeitS": round(ladezeit, 1), "werte": werte}, open(args.aus, "w", encoding="utf8"))
    print(f"{k}: {len(fragen)} Fragen × {len(chunks)} Chunks bewertet; Spitzen-RAM {ram:.0f} MiB; Latenz Median {np.median(dauer):.0f} ms; Datei {args.aus}")


if __name__ == "__main__":
    main()
