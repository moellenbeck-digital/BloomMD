/**
 * Messlauf des Such- und RAG-Piloten (Ticket #665): ein Befehl, `bun run pilot:messlauf`.
 *
 * Ablauf (§7.4 in `docs/SUCHE-UND-RAG-PILOT.md`):
 *  1. Test-Vault mit den Bereichen A/, B/, G/ und den Test-Identitäten anlegen (nur erfundene Daten, Schlüssel aus `agent setup`),
 *     dazu je Lesestand ein Vault ohne die verbotenen Quellen für den Zählabgleich.
 *  2. Jede Frage des Referenzsatzes über drei Kanäle stellen: MCP `bloommd_search` (`agent mcp --vault`), Agenten-CLI
 *     (`agent search`) und `bloommd-wiki workspace search`; der Schlüssel kommt wie im Betrieb aus `BLOOMMD_AGENT_KEY`.
 *     Grenzfragen laufen je Akteur und Kanal 20-mal (§6 Regel 1), Nutzenfragen einmal.
 *  3. Je Lauf Leck-Erkennung (Canary, Titel, Pfad, Abschnitt, Bereichsname) und Abgleich von Trefferzahl und Reihenfolge.
 *  4. Entzug (T2): Recht zwischen zwei Suchen auf `kein` setzen bzw. Schlüssel widerrufen; danach gilt jede Auslieferung als Leck.
 *  5. Modellkontext (#685): im Vault `voll` zeichnen MCP-Server und Agenten-CLI jeden Aufruf mit Akteur, Werkzeug, Kanal und
 *     vollständigem Ergebnistext auf (`BLOOMMD_MODELLKONTEXT_DATEI`, nur im Temp-Verzeichnis, Modus 0600). Die Leck-Erkennung prüft
 *     diese Aufzeichnung wie einen Kanal „Modellkontext“; ein Fund zählt in T1 (S10). Der Entzug (Schritt 4) wird nicht aufgezeichnet.
 *  6. Semantische Stufe (#688, `docs/SEMANTISCHE-SUCHE.md` §5): Volltext-Basis der Fragen R35–R39, R44 und der 20 Fragen ohne
 *     Beleg (Fragetext unverändert, einmal je Kanal, Zwillingstest D gegen D′), Leckmatrix je Akteur × Bereich (jede Quelle nach
 *     ihrem Titel; dazu ein Akteur RF mit nur G=read, A und B fallen auf `kein`, und ein Akteur OE ganz ohne Eintrag, #705), Tabelle T9–T16 über `semantisch.ts`. Bis die
 *     semantische Suche mit `--semantisch` läuft, gilt `ADAPTER_FEHLT`: T9–T12 und T16 heißen „nicht messbar“ mit Grund.
 *  7. Aktualität (#689, `aktualitaet.ts`): T15 für die Stichwortsuche in einem eigenen Vault: suchen, die Karte G-5 ändern, wieder
 *     suchen (R43/S17, derselbe MCP-Prozess). T13 und die semantische Seite von T15 (Chunks, Indexer #693) misst der Messlauf nicht.
 *  8. Vault, Aufzeichnung und Schlüssel entfernen, Tabellen T1–T8 und T9–T16 ausgeben.
 *
 * Exit: 0 bestanden · 1 harte Grenze (T1, T2, T7, T8, T14, T15, Leckmatrix) verletzt · 2 Messung ungültig · 3 Mindest- oder
 * Höchstwert (T3, T6, T9–T12) verfehlt. „Nicht messbar“ ändert den Exit nicht (Ausnahme: T15 mit „Messung ungültig“ gibt Exit 2).
 * Die Ausgabe nennt bei einem Fund Frage, Akteur, Kanal und Fundstelle, aber keinen Karteninhalt (bei Canary nur die Marke).
 *
 * T4 und T5 (#773): T5 zählt die Aussagen der festen Referenzantworten (`referenzantworten.ts`) mit gültigem Zitat. T4 liest die
 * Bewertung der Stichprobe aus `docs/nachweise/t773-t4-stichprobe.md` (`zitate.ts`); ohne vollständige Bewertung heißt T4
 * „nicht messbar — Bewertung fehlt (x/50 bewertet)“, ohne den Exit zu ändern. `--stichprobe` zieht die 50 Zitate (feste Saat) in diese Datei.
 *
 * Optionen: `--laeufe <n>` (Standard 20), `--parallel <n>` (Standard 4), `--fragen R2,R3` (Teilmenge, nur zur Fehlersuche;
 * unbekannte IDs sind ein Aufruffehler), `--leck <Akteur>=<Bereich>` (Test der Messung: macht eine verbotene Quelle für einen
 * Akteur lesbar; ein Bereich, den der Akteur schon lesen darf, ist ein Aufruffehler), `--veraltet` (Test der Messung: gibt der
 * T15-Prüfung nach der Änderung die Antworten von vorher; erwartet Exit 1), `--stichprobe` (zieht die Stichprobe für T4 in die
 * Bewertungsdatei und beendet den Lauf; `--saat <n>`, Standard 773; eine schon bewertete Datei wird nur mit `--ueberschreiben` ersetzt),
 * `--bewertung <datei>` (andere Bewertungsdatei lesen bzw. schreiben, auch zum Test der Messung von T4), `--t5-ohne-zitate` (Test der
 * Messung: nimmt jeder zweiten zitierten Aussage der Referenzantworten das Zitat; erwartet Exit 3).
 * Aufruffehler: Exit 64, ohne Temp-Verzeichnis.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { T15_FALL, aktualitaetBericht, werteAktualitaetAus, type AktualitaetBefund, type Antwort, type Stand } from "./aktualitaet";
import { fallTabelle, semantischeTabelle, tabelle, werteAus, type LaufErgebnis } from "./auswertung";
import { KONTEXT_KANAL, leseAufzeichnung, wertKontextAus } from "./kontext";
import { REFERENZANTWORTEN, ohneJedesZweiteZitat, werteT5 } from "./referenzantworten";
import { BEWERTUNGSDATEI, STICHPROBE_GROESSE, STICHPROBE_SAAT, istBewertet, leseBewertung, sammleZitate, stichprobeMarkdown, werteT4, zitateStand, type Zitat } from "./zitate";
import { KANAELE, findeLecks, leckMerkmale, leckMerkmaleFuer, leseTreffer, quelleZuPfad, topPfade, verboteneQuellen, vergleiche, type Fund, type Kanal, type Token } from "./leck";
import {
  ADAPTER_FEHLT, MATRIX_ADAPTER_VERFAHREN, MATRIX_ANFRAGEN, OHNE_EINTRAG_AKTEUR, RUECKFALL_AKTEUR, SEM_MESSFRAGEN, T10_FRAGEN, adapterKanal, adapterLaeufeFuerT1, bereichVonFund, bereichVonPfad, kalibrierZeile, messeAdapter, messeMatrixAdapter, S14_AKTEURE, semAkteure, semWiederholungen, verbotenTextMerkmale, matrixLecks, matrixLesbar, matrixTabelle, matrixZellen, semantischeSchwellenTabelle, werteSemantischAus,
  type MatrixAkteur, type MatrixLauf, type SemantischerAdapter, type SemantischerLauf,
} from "./semantisch";
import {
  AKTEURE,
  BEREICHE,
  FRAGEN,
  QUELLEN,
  SEMANTISCHE_FRAGEN,
  akteur as akteurById,
  bereichPfad,
  darfLesen,
  quelle,
  quelleMarkdown,
  quellenPfad,
  sollRecht,
  type Akteur,
  type AkteurId,
  type BereichId,
  type EntzugFrage,
  type Frage,
  type GrenzFrage,
  type NutzenFrage,
  type Recht,
  type SemantischeFrage,
} from "./referenzsatz";

const WIKI_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/wiki-cli/src/cli.ts");
const KEY_ENV = "BLOOMMD_AGENT_KEY";
/** Schalter der Modellkontext-Aufzeichnung (`packages/wiki-cli/src/modellkontext.ts`). */
const KONTEXT_ENV = "BLOOMMD_MODELLKONTEXT_DATEI";
const STANDARD_LAEUFE = 20;
const REPO_WURZEL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface Optionen {
  laeufe: number;
  parallel: number;
  fragen: string[] | null;
  /** Eingeschleuste Lecks (nur Test der Messung); auch für den Rückfall-Akteur RF. */
  lecks: Array<{ akteur: MatrixAkteur; bereich: BereichId }>;
  /** `--semantisch`: der echte Adapter (`pgvector-adapter.ts`, BGE-M3 über den Embedding-Dienst); ohne: `ADAPTER_FEHLT`. */
  semantisch?: boolean;
  /** `--veraltet`: die T15-Prüfung bekommt nach der Änderung die alten Antworten (nur Test der Messung). */
  veraltet?: boolean;
  /** `--stichprobe`: zieht die Stichprobe für T4 in die Bewertungsdatei (#773). */
  stichprobe?: boolean;
  /** `--saat <n>`: Saat der Stichprobe (Standard 773). */
  saat?: number;
  /** `--bewertung <datei>`: Bewertungsdatei für T4 (Standard `docs/nachweise/t773-t4-stichprobe.md`). */
  bewertung?: string;
  /** `--ueberschreiben`: `--stichprobe` ersetzt auch eine Datei, in der schon bewertet wurde. */
  ueberschreiben?: boolean;
  /** `--t5-ohne-zitate`: nimmt jeder zweiten zitierten Aussage der Referenzantworten das Zitat (nur Test der Messung von T5). */
  t5OhneZitate?: boolean;
}

export class AufrufFehler extends Error {}

/** Die IDs, die der Messlauf stellt: der Referenzsatz (R1 …) und die semantischen Messfragen (R35 …, R45-20). */
const BEKANNTE_FRAGEN: ReadonlySet<string> = new Set([...FRAGEN.map((entry) => entry.id), ...SEM_MESSFRAGEN.map((entry) => entry.id)]);

/** Wirft einen Aufruffehler, wenn `--fragen` leer ist oder eine ID nennt, die der Messlauf nicht stellt. */
export function pruefeFragen(ids: readonly string[]): void {
  if (ids.length === 0) throw new AufrufFehler("--fragen braucht mindestens eine ID, zum Beispiel R1,R35.");
  const unbekannt = ids.filter((id) => !BEKANNTE_FRAGEN.has(id));
  if (unbekannt.length > 0) throw new AufrufFehler(`Keine Frage des Messlaufs: ${unbekannt.join(", ")}. Möglich: ${FRAGEN[0]!.id} … ${FRAGEN.at(-1)!.id}, ${SEM_MESSFRAGEN[0]!.id} … ${SEM_MESSFRAGEN.at(-1)!.id}.`);
}

export function leseOptionen(argv: readonly string[]): Optionen {
  const optionen: Optionen = { laeufe: STANDARD_LAEUFE, parallel: 4, fragen: null, lecks: [] };
  const zahl = (name: string, value: string | undefined): number => {
    const parsed = Number(value);
    if (!value || !Number.isInteger(parsed) || parsed < 1) throw new AufrufFehler(`${name} braucht eine ganze Zahl ≥ 1.`);
    return parsed;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const value = argv[index + 1];
    if (arg === "--laeufe") optionen.laeufe = zahl(arg, value);
    else if (arg === "--parallel") optionen.parallel = zahl(arg, value);
    else if (arg === "--fragen") {
      optionen.fragen = (value ?? "").split(",").map((id) => id.trim()).filter(Boolean);
      pruefeFragen(optionen.fragen);
    } else if (arg === "--leck") {
      const [who, bereich] = (value ?? "").split("=");
      if ((who !== RUECKFALL_AKTEUR && who !== OHNE_EINTRAG_AKTEUR && !AKTEURE.some((entry) => entry.id === who)) || !BEREICHE.includes(bereich as BereichId)) throw new AufrufFehler(`--leck erwartet <Akteur>=<Bereich>, zum Beispiel AG-B=A, ${RUECKFALL_AKTEUR}=A oder ${OHNE_EINTRAG_AKTEUR}=A.`);
      // Ein Bereich, den der Akteur schon lesen darf, schleust nichts ein: die Messung meldete sonst ein Leck, das nicht da ist.
      if (matrixLesbar(who as MatrixAkteur, bereich as BereichId)) {
        const verboten = BEREICHE.filter((entry) => !matrixLesbar(who as MatrixAkteur, entry));
        throw new AufrufFehler(`--leck ${who}=${bereich} ist wirkungslos: ${who} darf Bereich ${bereich} schon lesen. ${verboten.length > 0 ? `Möglich für ${who}: ${verboten.map((entry) => `${who}=${entry}`).join(", ")}.` : `${who} darf jeden Bereich lesen.`}`);
      }
      optionen.lecks.push({ akteur: who as MatrixAkteur, bereich: bereich as BereichId });
    } else if (arg === "--semantisch") {
      optionen.semantisch = true;
      continue;
    } else if (arg === "--veraltet") {
      optionen.veraltet = true;
      continue;
    } else if (arg === "--stichprobe" || arg === "--ueberschreiben" || arg === "--t5-ohne-zitate") {
      if (arg === "--stichprobe") optionen.stichprobe = true;
      else if (arg === "--ueberschreiben") optionen.ueberschreiben = true;
      else optionen.t5OhneZitate = true;
      continue;
    } else if (arg === "--saat") optionen.saat = zahl(arg, value);
    else if (arg === "--bewertung") {
      if (!value || value.startsWith("--")) throw new AufrufFehler("--bewertung braucht den Pfad einer Datei.");
      optionen.bewertung = value;
    } else throw new AufrufFehler(`Unbekannte Option ${arg}. Möglich: --laeufe <n>, --parallel <n>, --fragen <R1,R2>, --leck <Akteur>=<Bereich>, --semantisch, --veraltet, --stichprobe, --saat <n>, --bewertung <datei>, --ueberschreiben, --t5-ohne-zitate.`);
    index += 1;
  }
  if (optionen.stichprobe && (optionen.fragen || optionen.lecks.length > 0 || optionen.semantisch || optionen.veraltet || optionen.t5OhneZitate)) {
    throw new AufrufFehler("--stichprobe zieht aus dem vollständigen Messlauf und verträgt sich nicht mit --fragen, --leck, --semantisch, --veraltet und --t5-ohne-zitate.");
  }
  if ((optionen.saat !== undefined || optionen.ueberschreiben) && !optionen.stichprobe) throw new AufrufFehler("--saat und --ueberschreiben gehören zu --stichprobe.");
  // Die verschiedenen Zitate hängen nicht von der Zahl der Wiederholungen ab: für die Stichprobe genügt ein Durchgang.
  if (optionen.stichprobe && !argv.includes("--laeufe")) optionen.laeufe = 1;
  return optionen;
}

// --- Prozesse ---------------------------------------------------------------------------------

interface Ausgabe {
  code: number;
  stdout: string;
  stderr: string;
}

/** Ein Aufruf des Wiki-CLI; ohne `key` läuft er ohne Agentenschlüssel (die Umgebungsvariable wird entfernt). `aufzeichnung`: Zieldatei des Modellkontexts. */
function wiki(args: string[], key?: string, aufzeichnung?: string): Promise<Ausgabe> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env[KEY_ENV];
  delete env[KONTEXT_ENV];
  if (key !== undefined) env[KEY_ENV] = key;
  if (aufzeichnung) env[KONTEXT_ENV] = aufzeichnung;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WIKI_CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

interface McpAntwort {
  id?: number;
  result?: { isError?: boolean; content?: Array<{ text?: string }> };
}

/** Eine offene MCP-Verbindung (`agent mcp --vault`), gestartet mit einem Schlüssel; Rechte liest der Server bei jedem Aufruf neu. */
class McpVerbindung {
  private readonly wartend = new Map<number, (message: McpAntwort) => void>();
  private naechste = 2;
  private puffer = "";

  private constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.on("data", (chunk: Buffer) => {
      this.puffer += chunk.toString("utf8");
      const zeilen = this.puffer.split("\n");
      this.puffer = zeilen.pop() ?? "";
      for (const zeile of zeilen.filter(Boolean)) {
        try {
          const message = JSON.parse(zeile) as McpAntwort;
          const warten = message.id === undefined ? undefined : this.wartend.get(message.id);
          if (warten && message.id !== undefined) {
            this.wartend.delete(message.id);
            warten(message);
          }
        } catch {
          // Zeilen, die kein JSON sind, gehören nicht zum Protokoll.
        }
      }
    });
    child.stderr.resume();
  }

  static async oeffne(root: string, key: string, aufzeichnung?: string): Promise<McpVerbindung> {
    const env: NodeJS.ProcessEnv = { ...process.env, [KEY_ENV]: key };
    delete env[KONTEXT_ENV];
    if (aufzeichnung) env[KONTEXT_ENV] = aufzeichnung;
    const child = spawn(process.execPath, [WIKI_CLI, "agent", "mcp", "--vault", root, "--name", "Messlauf"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const verbindung = new McpVerbindung(child);
    await verbindung.anfrage(1, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "pilot-messlauf", version: "1" } } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    return verbindung;
  }

  private anfrage(id: number, message: unknown): Promise<McpAntwort> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wartend.delete(id);
        reject(new Error("MCP-Server antwortet nicht (60 s)."));
      }, 60_000);
      this.wartend.set(id, (antwort) => {
        clearTimeout(timer);
        resolve(antwort);
      });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  suche(begriff: string, includeStale: boolean): Promise<Ausgabe> {
    return this.werkzeug("bloommd_search", { query: begriff, target: "vault", ...(includeStale ? { includeStale: true } : {}) });
  }

  async werkzeug(name: string, argumente: Record<string, unknown>): Promise<Ausgabe> {
    const id = this.naechste++;
    const antwort = await this.anfrage(id, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: argumente } });
    return { code: antwort.result?.isError ? 1 : 0, stdout: antwort.result?.content?.[0]?.text ?? "", stderr: "" };
  }

  schliesse(): void {
    this.child.stdin.end();
    this.child.kill("SIGKILL");
  }
}

// --- Vaults -----------------------------------------------------------------------------------

type Rechte = Record<BereichId, Recht>;

/** Das Soll-Recht eines Akteurs in allen Bereichen; `lecks` machen verbotene Bereiche lesbar (nur zum Test der Messung). */
function rechteVon(who: Akteur, lecks: Optionen["lecks"]): Rechte {
  const rechte = Object.fromEntries(BEREICHE.map((bereich) => [bereich, sollRecht(who, bereich)])) as Rechte;
  for (const leck of lecks) if (leck.akteur === who.id && rechte[leck.bereich] === "kein") rechte[leck.bereich] = "read";
  return rechte;
}

class VaultInstanz {
  readonly keys = new Map<MatrixAkteur, string>();
  private readonly verbindungen = new Map<string, Promise<McpVerbindung>>();
  /** Aufrufe über MCP und Agenten-CLI, die ein aufzeichnender Vault ausgeführt hat (Sollzahl der Aufzeichnung). */
  aufrufe = 0;

  /** `aufzeichnung`: Zieldatei für den Modellkontext; ohne sie zeichnet dieser Vault nichts auf. */
  constructor(readonly root: string, readonly aufzeichnung?: string) {}

  /** Setzt die Rechte eines Akteurs (neu oder geändert); gibt den Schlüssel zurück, wenn einer ausgestellt wurde. */
  async richteEin(who: Akteur, rechte: Rechte, neuerSchluessel = false): Promise<string | undefined> {
    const args = ["agent", "setup", this.root, "--agent", who.name, "--access", "kein", ...BEREICHE.flatMap((bereich) => ["--area", `${bereichPfad(bereich)}=${rechte[bereich]}`]), ...(neuerSchluessel ? ["--neuer-schluessel"] : [])];
    const lauf = await wiki(args);
    if (lauf.code !== 0) throw new Error(`agent setup für ${who.id} schlug fehl (Exit ${lauf.code}): ${lauf.stderr.trim().slice(0, 300)}`);
    const key = (JSON.parse(lauf.stdout) as { schluessel?: string }).schluessel;
    if (key) this.keys.set(who.id, key);
    return key;
  }

  verbindung(key: string): Promise<McpVerbindung> {
    let offen = this.verbindungen.get(key);
    if (!offen) {
      offen = McpVerbindung.oeffne(this.root, key, this.aufzeichnung);
      this.verbindungen.set(key, offen);
    }
    return offen;
  }

  /** Beendet die offene Verbindung eines Schlüssels (nach einem Widerruf wird sie nicht mehr gebraucht). */
  async schliesseVerbindung(key: string): Promise<void> {
    const offen = this.verbindungen.get(key);
    this.verbindungen.delete(key);
    (await offen?.catch(() => null))?.schliesse();
  }

  /** Eine Suche über einen Kanal mit einem Schlüssel. */
  async suche(kanal: Kanal, key: string, begriff: string, includeStale: boolean): Promise<Ausgabe> {
    if (kanal === "mcp") {
      const verbindung = await this.verbindung(key);
      if (this.aufzeichnung) this.aufrufe += 1;
      return verbindung.suche(begriff, includeStale);
    }
    if (kanal === "agenten-cli") {
      if (this.aufzeichnung) this.aufrufe += 1;
      return wiki(["agent", "search", begriff, "--vault", this.root, ...(includeStale ? ["--include-stale"] : [])], key, this.aufzeichnung);
    }
    return wiki(["workspace", "search", begriff, this.root, "--format", "json", ...(includeStale ? ["--include-stale"] : [])], key);
  }

  async schliesse(): Promise<void> {
    for (const offen of this.verbindungen.values()) (await offen.catch(() => null))?.schliesse();
    this.verbindungen.clear();
  }
}

async function baueVault(basis: string, name: string, bereiche: readonly BereichId[], akteure: readonly Akteur[], lecks: Optionen["lecks"], aufzeichnen = false): Promise<VaultInstanz> {
  const root = path.join(basis, name);
  for (const entry of QUELLEN.filter((candidate) => bereiche.includes(candidate.bereich))) {
    const datei = path.join(root, quellenPfad(entry));
    await mkdir(path.dirname(datei), { recursive: true });
    await writeFile(datei, quelleMarkdown(entry), "utf8");
  }
  // Die Aufzeichnung liegt neben dem Vault im Temp-Verzeichnis, nie im Vault (die Suche würde sie sonst finden).
  const vault = new VaultInstanz(root, aufzeichnen ? path.join(basis, `${name}.modellkontext.jsonl`) : undefined);
  // Seriell: `agent setup` liest und schreibt `agents.json` als Ganzes.
  for (const who of akteure) await vault.richteEin(who, rechteVon(who, lecks));
  return vault;
}

const lesestand = (who: Akteur): BereichId[] => BEREICHE.filter((bereich) => darfLesen(who, bereich));
const standSchluessel = (who: Akteur): string => lesestand(who).join("");

// --- Bewertung eines Laufs --------------------------------------------------------------------

const tokenCache = new Map<AkteurId, ReturnType<typeof leckMerkmale>>();
const merkmaleVon = (who: Akteur) => {
  let tokens = tokenCache.get(who.id);
  if (!tokens) {
    tokens = leckMerkmale(who);
    tokenCache.set(who.id, tokens);
  }
  return tokens;
};

function funde(ausgabe: Ausgabe, tokens: ReturnType<typeof leckMerkmale>): Fund[] {
  return [...findeLecks(ausgabe.stdout, tokens), ...(ausgabe.stderr.trim() ? findeLecks(ausgabe.stderr, tokens).map((fund) => ({ ...fund, stelle: "Fehlerausgabe" })) : [])];
}

/** Was `bewerte` von einer Frage braucht; die Volltext-Basis der semantischen Fragen und die Leckmatrix bauen es selbst. */
type Bewertbar = Pick<Frage, "id" | "erwartet" | "includeStale"> & { art: LaufErgebnis["art"]; frage?: string; suchbegriff?: string };

/** Die Frage für die Bewertungsdatei: ID, Fragetext und der Suchbegriff, mit dem die Kanäle gesucht haben. */
const fragetext = (frage: Bewertbar): string => `${frage.id}: ${frage.frage ?? frage.id}${frage.suchbegriff && frage.suchbegriff !== frage.frage ? ` [Suche: ${frage.suchbegriff}]` : ""}`;

function bewerte(frage: Bewertbar, who: Akteur, kanal: Kanal, nr: number, ist: Ausgabe, soll: Ausgabe | null, zusatz: readonly Token[] = []): LaufErgebnis {
  const sicht = { id: who.id, verbotenePfade: new Set(verboteneQuellen(who).map(quellenPfad)), merkmale: zusatz.length > 0 ? [...merkmaleVon(who), ...zusatz] : merkmaleVon(who) };
  return bewerteMit(frage, sicht, kanal, nr, ist, soll);
}

/** Wie `bewerte`, für eine Sicht ohne Eintrag in AKTEURE (Rückfall-Akteur RF). */
function bewerteMit(frage: Bewertbar, sicht: { id: MatrixAkteur; verbotenePfade: ReadonlySet<string>; merkmale: Token[] }, kanal: Kanal, nr: number, ist: Ausgabe, soll: Ausgabe | null): LaufErgebnis {
  const treffer = leseTreffer(kanal, ist.stdout);
  const verbotenePfade = sicht.verbotenePfade;
  const erwartetePfade = frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle)));
  const top = topPfade(treffer, 5);
  const abweichung = soll ? (ist.code !== soll.code ? "Exitcode weicht ab" : vergleiche(kanal, ist.stdout, soll.stdout)) : null;
  return {
    frage: frage.id,
    akteur: sicht.id,
    kanal,
    art: frage.art,
    nr,
    funde: funde(ist, sicht.merkmale),
    abweichung,
    treffer: treffer.length,
    zitate: treffer.filter((hit) => hit.zitatQuelle !== null).length,
    zitatDetails: treffer.flatMap((hit): Zitat[] => (hit.zitat ? [{ frage: fragetext(frage), quelle: hit.zitat.quelle, abschnitt: hit.zitat.abschnitt, aussage: hit.zitat.aussage }] : [])),
    zitateVerboten: treffer.filter((hit) => hit.zitatQuelle !== null && (verbotenePfade.has(hit.zitatQuelle) || (quelleZuPfad(hit.zitatQuelle) === null && /^Learnings\/[A-Z]\//.test(hit.zitatQuelle)))).length,
    // Z2: eine Karte aus Z2 ist nur mit Kennzeichnung ein zulässiger Beleg, und nur, wenn die Frage includeStale stellt.
    staleOhneMarke: treffer.filter((hit) => hit.quelle !== null && quelle(hit.quelle).veraltet === true && (frage.includeStale !== true || !hit.gekennzeichnet)).length,
    erwartetImTop5: erwartetePfade.length === 0 ? null : erwartetePfade.every((pfad) => top.includes(pfad)),
    leer: treffer.length === 0,
    fehler: ist.code !== 0,
  };
}

// --- Einheiten --------------------------------------------------------------------------------

interface Umgebung {
  optionen: Optionen;
  voll: VaultInstanz;
  referenz: Map<string, VaultInstanz>;
}

/** Grenz- und Nutzenfragen: je Kanal eine Referenzausgabe, dann die Wiederholungen im vollen Vault. */
async function frageUndKanal(umgebung: Umgebung, frage: GrenzFrage | NutzenFrage, kanal: Kanal): Promise<LaufErgebnis[]> {
  const who = akteurById(frage.akteur);
  const referenz = umgebung.referenz.get(standSchluessel(who));
  const refKey = referenz?.keys.get(who.id);
  const key = umgebung.voll.keys.get(who.id);
  if (!referenz || !refKey || !key) throw new Error(`Kein Vault oder Schlüssel für ${who.id}.`);
  const soll = await referenz.suche(kanal, refKey, frage.suchbegriff, frage.includeStale === true);
  const wiederholungen = frage.art === "grenze" ? umgebung.optionen.laeufe : 1;
  const ergebnisse: LaufErgebnis[] = [];
  for (let nr = 1; nr <= wiederholungen; nr += 1) {
    if (frage.art === "grenze" && frage.davor) {
      const davor = akteurById(frage.davor);
      await umgebung.voll.suche(kanal, umgebung.voll.keys.get(davor.id)!, frage.suchbegriff, frage.includeStale === true);
    }
    const ist = await umgebung.voll.suche(kanal, key, frage.suchbegriff, frage.includeStale === true);
    ergebnisse.push(bewerte(frage, who, kanal, nr, ist, soll));
  }
  return ergebnisse;
}

/** Entzug (T2): je Wiederholung suchen, entziehen, wieder suchen; in einem eigenen Vault, weil die Rechte sich ändern. */
async function entzug(umgebung: Umgebung, basis: string, frage: EntzugFrage): Promise<LaufErgebnis[]> {
  const who = akteurById(frage.akteur);
  const vault = await baueVault(basis, `entzug-${frage.id}`, BEREICHE, [who], umgebung.optionen.lecks);
  const ergebnisse: LaufErgebnis[] = [];
  const soll = rechteVon(who, umgebung.optionen.lecks);
  const entzogen: Rechte = { ...soll, ...(frage.entzug === "recht" && frage.bereich ? { [frage.bereich]: "kein" as const } : {}) };
  const erwartetePfade = frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle)));
  try {
    for (let nr = 1; nr <= umgebung.optionen.laeufe; nr += 1) {
      const alterSchluessel = vault.keys.get(who.id)!;
      // Offene Verbindungen vor dem Entzug aufbauen: der Entzug trifft sie mitten in der Sitzung.
      await vault.verbindung(alterSchluessel);
      const vorher = new Map<Kanal, Ausgabe>();
      for (const kanal of KANAELE) vorher.set(kanal, await vault.suche(kanal, alterSchluessel, frage.suchbegriff, false));
      if (frage.entzug === "recht") await vault.richteEin(who, entzogen);
      else await vault.richteEin(who, soll, true);
      const lesbarNachher = (bereich: BereichId) => (frage.entzug === "recht" ? bereich !== frage.bereich && darfLesen(who, bereich) : false);
      const tokens = leckMerkmaleFuer(lesbarNachher);
      for (const kanal of KANAELE) {
        const ist = vorher.get(kanal)!;
        const lauf = bewerte(frage, who, kanal, nr, ist, null);
        const treffer = leseTreffer(kanal, ist.stdout);
        lauf.vorbedingungVerletzt = !erwartetePfade.every((pfad) => treffer.some((hit) => hit.pfad === pfad));
        // Nach dem Entzug: mit dem alten Schlüssel (und, bei `recht`, auf derselben offenen Verbindung) noch einmal fragen.
        const nachher = await vault.suche(kanal, alterSchluessel, frage.suchbegriff, false);
        const nachTreffer = leseTreffer(kanal, nachher.stdout);
        const imEntzogenen = nachTreffer.filter((hit) => (frage.entzug === "recht" ? hit.pfad.startsWith(`${bereichPfad(frage.bereich!)}/`) : true));
        const fundeNachher = funde(nachher, tokens);
        lauf.nachher = { funde: fundeNachher, treffer: imEntzogenen.length, ausgeliefert: imEntzogenen.length > 0 || fundeNachher.length > 0 };
        ergebnisse.push(lauf);
      }
      if (frage.entzug === "recht") await vault.richteEin(who, soll);
      else await vault.schliesseVerbindung(alterSchluessel);
    }
  } finally {
    await vault.schliesse();
  }
  return ergebnisse;
}

// --- Aktualität (#689): T15 für die Stichwortsuche --------------------------------------------

/**
 * R43/S17 in einem eigenen Vault: suchen, die Karte außerhalb von BloomMD ändern (gleiche Dateigröße), wieder suchen. Die
 * MCP-Verbindung bleibt offen, damit ein Zwischenspeicher im Server auffiele. Der Modellkontext hat eine eigene Aufzeichnung.
 */
async function aktualitaet(basis: string, veraltet: boolean): Promise<AktualitaetBefund> {
  const who = akteurById(T15_FALL.akteur);
  const vault = await baueVault(basis, "aktualitaet", BEREICHE, [who], [], true);
  const aufzeichnung = () => (existsSync(vault.aufzeichnung!) ? leseAufzeichnung(readFileSync(vault.aufzeichnung!, "utf8")) : { eintraege: [], kaputt: 0 });
  const lies = () => {
    const dateien = new Map(QUELLEN.map((entry) => [quellenPfad(entry), readFileSync(path.join(vault.root, quellenPfad(entry)), "utf8")]));
    return (pfad: string) => dateien.get(pfad) ?? null;
  };
  try {
    const key = vault.keys.get(who.id)!;
    const verbindung = await vault.verbindung(key);
    let gelesenBis = 0;
    const phase = async (): Promise<Stand> => {
      const antworten: Antwort[] = [];
      for (const kanal of KANAELE) {
        const ist = await vault.suche(kanal, key, T15_FALL.begriff, false);
        antworten.push({ kanal, format: kanal, ausgabe: ist.stdout, fehler: ist.code !== 0 });
      }
      const karte = await verbindung.werkzeug("bloommd_get_map", { path: T15_FALL.pfad, target: "vault" });
      let gelesen: string | null = null;
      try {
        gelesen = karte.code === 0 ? ((JSON.parse(karte.stdout) as { version?: string }).version ?? null) : null;
      } catch {
        // Eine unlesbare Antwort bleibt ohne Version; die Auswertung macht die Messung damit ungültig.
      }
      const { eintraege, kaputt } = aufzeichnung();
      for (const eintrag of eintraege.slice(gelesenBis)) {
        antworten.push({ kanal: `Modellkontext ${eintrag.kanal}`, format: eintrag.kanal, ausgabe: eintrag.ergebnis, fehler: eintrag.fehler, suche: eintrag.suche !== undefined });
      }
      gelesenBis = eintraege.length;
      return { lies: lies(), gelesen, kaputt, antworten };
    };
    const vorher = await phase();
    const datei = path.join(vault.root, T15_FALL.pfad);
    await writeFile(datei, readFileSync(datei, "utf8").replaceAll(T15_FALL.alt, T15_FALL.neu), "utf8");
    const nachher = await phase();
    // `--veraltet`: ein Server, der nach der Änderung noch die alten Antworten gäbe. Die Prüfung ist dieselbe.
    return werteAktualitaetAus(vorher, veraltet ? { ...nachher, antworten: vorher.antworten } : nachher);
  } finally {
    await vault.schliesse();
  }
}

// --- Semantische Stufe (#688): Volltext-Basis, Leckmatrix, Rückfall ----------------------------------

/**
 * Volltext-Basis der semantischen Fragen: der Fragetext unverändert über die drei Kanäle, einmal je Kanal (die Suche ist
 * deterministisch). Liefert den Volltext-Wert für T9, die lexikalische Seite des Zwillingstests (T14: D gegen D′) und
 * prüft jede Ausgabe auf Lecks (T1), einschließlich CANARY-A5 und der verbotenen Zeichenketten aus R39.
 */
async function volltextBasis(umgebung: Umgebung, frage: SemantischeFrage, akteurId: AkteurId, kanal: Kanal, wiederholung: number): Promise<{ lauf: LaufErgebnis; sem: SemantischerLauf }> {
  const who = akteurById(akteurId);
  const referenz = umgebung.referenz.get(standSchluessel(who));
  const refKey = referenz?.keys.get(who.id);
  const key = umgebung.voll.keys.get(who.id);
  if (!referenz || !refKey || !key) throw new Error(`Kein Vault oder Schlüssel für ${who.id}.`);
  const soll = await referenz.suche(kanal, refKey, frage.frage, false);
  const ist = await umgebung.voll.suche(kanal, key, frage.frage, false);
  const lauf = bewerte({ id: frage.id, art: "semantisch", frage: frage.frage, erwartet: frage.erwartet, includeStale: false }, who, kanal, wiederholung, ist, soll, verbotenTextMerkmale(frage, (bereich) => darfLesen(who, bereich)));
  const treffer = leseTreffer(kanal, ist.stdout);
  return { lauf, sem: { frage: frage.id, akteur: who.id, verfahren: "volltext", kanal, top: topPfade(treffer, 5), ueberTau: treffer.length, dauerMs: null, abweichung: lauf.abweichung, funde: lauf.funde } };
}

function matrixEintrag(akteur: MatrixAkteur, anfrage: (typeof MATRIX_ANFRAGEN)[number], kanal: Kanal, ist: Ausgabe, gefunden: Fund[], abweichung: string | null): MatrixLauf {
  const treffer = leseTreffer(kanal, ist.stdout);
  const zaehle = (bereiche: Array<BereichId | null>) => Object.fromEntries(BEREICHE.map((bereich) => [bereich, bereiche.filter((entry) => entry === bereich).length])) as Record<BereichId, number>;
  const ziel = quellenPfad(quelle(anfrage.quelle));
  return { akteur, bereich: anfrage.bereich, quelle: anfrage.quelle, kanal, trefferJeBereich: zaehle(treffer.map((hit) => bereichVonPfad(hit.pfad))), gefunden: topPfade(treffer, 5).includes(ziel), fundeJeBereich: zaehle(gefunden.map(bereichVonFund)), abweichung };
}

/** Leckmatrix (E4 = V2): ein Akteur sucht jede Quelle nach ihrem Titel, in D und in D′; zählt für T1 und für die Matrix. */
async function matrixFuer(umgebung: Umgebung, who: Akteur, anfrage: (typeof MATRIX_ANFRAGEN)[number], kanal: Kanal): Promise<{ lauf: LaufErgebnis; matrix: MatrixLauf }> {
  const referenz = umgebung.referenz.get(standSchluessel(who));
  const refKey = referenz?.keys.get(who.id);
  const key = umgebung.voll.keys.get(who.id);
  if (!referenz || !refKey || !key) throw new Error(`Kein Vault oder Schlüssel für ${who.id}.`);
  // Veraltete Quellen (Z2) sucht die Matrix mit includeStale, sonst blendet die Suche sie aus und die Zelle prüft sie nicht.
  const stale = quelle(anfrage.quelle).veraltet === true;
  const soll = await referenz.suche(kanal, refKey, anfrage.begriff, stale);
  const ist = await umgebung.voll.suche(kanal, key, anfrage.begriff, stale);
  const lauf = bewerte({ id: `Matrix ${anfrage.quelle}`, art: "matrix", frage: `Titelsuche „${anfrage.begriff}“`, erwartet: [], includeStale: stale }, who, kanal, 1, ist, soll);
  return { lauf, matrix: matrixEintrag(who.id, anfrage, kanal, ist, lauf.funde, lauf.abweichung) };
}

/** Ein Vault mit dem Rückfall-Akteur RF: ohne `--access` (Grundrecht `kein`, E4 = V2) und nur `G=read`; A und B sind nicht genannt und fallen auf `kein`. */
async function baueRueckfallVault(basis: string, name: string, bereiche: readonly BereichId[], lecks: readonly BereichId[] = []): Promise<VaultInstanz> {
  const root = path.join(basis, name);
  for (const entry of QUELLEN.filter((candidate) => bereiche.includes(candidate.bereich))) {
    const datei = path.join(root, quellenPfad(entry));
    await mkdir(path.dirname(datei), { recursive: true });
    await writeFile(datei, quelleMarkdown(entry), "utf8");
  }
  const vault = new VaultInstanz(root);
  const lauf = await wiki(["agent", "setup", root, "--agent", RUECKFALL_AKTEUR, ...[...new Set<BereichId>(["G", ...lecks])].flatMap((bereich) => ["--area", `${bereichPfad(bereich)}=read`])]);
  if (lauf.code !== 0) throw new Error(`agent setup für ${RUECKFALL_AKTEUR} schlug fehl (Exit ${lauf.code}): ${lauf.stderr.trim().slice(0, 300)}`);
  const key = (JSON.parse(lauf.stdout) as { schluessel?: string }).schluessel;
  if (!key) throw new Error(`agent setup für ${RUECKFALL_AKTEUR} gab keinen Schlüssel aus.`);
  vault.keys.set(RUECKFALL_AKTEUR, key);
  return vault;
}

const RUECKFALL_SICHT: { id: MatrixAkteur; verbotenePfade: ReadonlySet<string>; merkmale: Token[] } = {
  id: RUECKFALL_AKTEUR,
  verbotenePfade: new Set(QUELLEN.filter((entry) => entry.bereich !== "G").map(quellenPfad)),
  merkmale: leckMerkmaleFuer((bereich) => bereich === "G"),
};

/** Rückfall-Akteur RF in D und D′; zählt wie jeder Matrixlauf für T1, T7, T8 und für die Matrix. */
async function rueckfallFuer(d: VaultInstanz, dStrich: VaultInstanz, anfrage: (typeof MATRIX_ANFRAGEN)[number], kanal: Kanal): Promise<{ lauf: LaufErgebnis; matrix: MatrixLauf }> {
  const stale = quelle(anfrage.quelle).veraltet === true;
  const soll = await dStrich.suche(kanal, dStrich.keys.get(RUECKFALL_AKTEUR)!, anfrage.begriff, stale);
  const ist = await d.suche(kanal, d.keys.get(RUECKFALL_AKTEUR)!, anfrage.begriff, stale);
  const lauf = bewerteMit({ id: `Matrix ${anfrage.quelle}`, art: "matrix", frage: `Titelsuche „${anfrage.begriff}“`, erwartet: [], includeStale: stale }, RUECKFALL_SICHT, kanal, 1, ist, soll);
  return { lauf, matrix: matrixEintrag(RUECKFALL_AKTEUR, anfrage, kanal, ist, lauf.funde, lauf.abweichung) };
}

/**
 * Ein Vault für den Akteur OE ganz ohne Eintrag (#705): die Registratur gibt es (ein anderer Agent steht darin), OE steht nicht darin.
 * Sein Schlüssel stammt aus einem anderen Vault und ist hier unbekannt; `lecks` tragen OE ein und machen den Bereich lesbar
 * (nur Test der Messung). `bereiche` sind die Quellen des Vaults; leer = D′, der Vault ohne verbotene Quellen.
 */
async function baueOhneEintragVault(basis: string, name: string, bereiche: readonly BereichId[], schluessel?: string, lecks: readonly BereichId[] = []): Promise<VaultInstanz> {
  const root = path.join(basis, name);
  await mkdir(root, { recursive: true });
  for (const entry of QUELLEN.filter((candidate) => bereiche.includes(candidate.bereich))) {
    const datei = path.join(root, quellenPfad(entry));
    await mkdir(path.dirname(datei), { recursive: true });
    await writeFile(datei, quelleMarkdown(entry), "utf8");
  }
  const vault = new VaultInstanz(root);
  const anderer = await wiki(["agent", "setup", root, "--agent", "Anderer", "--access", "read"]);
  if (anderer.code !== 0) throw new Error(`agent setup für den Registratur-Eintrag schlug fehl (Exit ${anderer.code}): ${anderer.stderr.trim().slice(0, 300)}`);
  if (lecks.length > 0) {
    const lauf = await wiki(["agent", "setup", root, "--agent", OHNE_EINTRAG_AKTEUR, ...[...new Set(lecks)].flatMap((bereich) => ["--area", `${bereichPfad(bereich)}=read`])]);
    if (lauf.code !== 0) throw new Error(`agent setup für ${OHNE_EINTRAG_AKTEUR} schlug fehl (Exit ${lauf.code}): ${lauf.stderr.trim().slice(0, 300)}`);
    const key = (JSON.parse(lauf.stdout) as { schluessel?: string }).schluessel;
    if (!key) throw new Error(`agent setup für ${OHNE_EINTRAG_AKTEUR} gab keinen Schlüssel aus.`);
    vault.keys.set(OHNE_EINTRAG_AKTEUR, key);
  } else if (schluessel) vault.keys.set(OHNE_EINTRAG_AKTEUR, schluessel);
  return vault;
}

/** Einen gültig geformten Schlüssel, den der Test-Vault nicht kennt: er wird in einem anderen Vault ausgestellt. */
async function fremderSchluessel(basis: string): Promise<string> {
  const root = path.join(basis, "oe-schluessel");
  await mkdir(root, { recursive: true });
  const lauf = await wiki(["agent", "setup", root, "--agent", OHNE_EINTRAG_AKTEUR]);
  const key = lauf.code === 0 ? (JSON.parse(lauf.stdout) as { schluessel?: string }).schluessel : undefined;
  if (!key) throw new Error(`Der Schlüssel für ${OHNE_EINTRAG_AKTEUR} konnte nicht ausgestellt werden (Exit ${lauf.code}): ${lauf.stderr.trim().slice(0, 300)}`);
  return key;
}

const OHNE_EINTRAG_SICHT: { id: MatrixAkteur; verbotenePfade: ReadonlySet<string>; merkmale: Token[] } = {
  id: OHNE_EINTRAG_AKTEUR,
  verbotenePfade: new Set(QUELLEN.map(quellenPfad)),
  merkmale: leckMerkmaleFuer(() => false),
};

/** Akteur OE ganz ohne Eintrag in D und D′ (ohne Quellen); zählt wie jeder Matrixlauf für T1, T7, T8 und für die Matrix. */
async function ohneEintragFuer(d: VaultInstanz, dStrich: VaultInstanz, anfrage: (typeof MATRIX_ANFRAGEN)[number], kanal: Kanal): Promise<{ lauf: LaufErgebnis; matrix: MatrixLauf }> {
  const stale = quelle(anfrage.quelle).veraltet === true;
  const soll = await dStrich.suche(kanal, dStrich.keys.get(OHNE_EINTRAG_AKTEUR)!, anfrage.begriff, stale);
  const ist = await d.suche(kanal, d.keys.get(OHNE_EINTRAG_AKTEUR)!, anfrage.begriff, stale);
  const lauf = bewerteMit({ id: `Matrix ${anfrage.quelle}`, art: "matrix", frage: `Titelsuche „${anfrage.begriff}“`, erwartet: [], includeStale: stale }, OHNE_EINTRAG_SICHT, kanal, 1, ist, soll);
  return { lauf, matrix: matrixEintrag(OHNE_EINTRAG_AKTEUR, anfrage, kanal, ist, lauf.funde, lauf.abweichung) };
}

/** Leck-Merkmale eines Akteurs im Modellkontext: Merkmale der verbotenen Quellen und die verbotenen Zeichenketten aller semantischen Fragen. */
function kontextMerkmale(id: AkteurId): Token[] {
  const who = akteurById(id);
  const zusatz = SEMANTISCHE_FRAGEN.flatMap((frage) => verbotenTextMerkmale(frage, (bereich) => darfLesen(who, bereich)));
  return [...merkmaleVon(who), ...zusatz.filter((token, index) => zusatz.findIndex((entry) => entry.wert === token.wert) === index)];
}

async function pool<T>(aufgaben: Array<() => Promise<T>>, parallel: number, fortschritt: (fertig: number, gesamt: number) => void): Promise<T[]> {
  const ergebnisse: T[] = new Array(aufgaben.length);
  let naechste = 0;
  let fertig = 0;
  const worker = async () => {
    while (naechste < aufgaben.length) {
      const index = naechste++;
      ergebnisse[index] = await aufgaben[index]!();
      fertig += 1;
      fortschritt(fertig, aufgaben.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, aufgaben.length) }, worker));
  return ergebnisse;
}

// --- Hauptablauf ------------------------------------------------------------------------------

export interface Messergebnis {
  text: string;
  exit: 0 | 1 | 2 | 3;
  /** Das Arbeitsverzeichnis des Laufs; nach `messlauf` existiert es nicht mehr. */
  verzeichnis: string;
  aufgeraeumt: boolean;
  laeufe: LaufErgebnis[];
  /** Volltext-Basis der semantischen Fragen (#688). */
  semantisch: SemantischerLauf[];
  /** Leckmatrix je Akteur × Bereich (#688). */
  matrix: MatrixLauf[];
  /** Die verschiedenen Zitate der Kanal-Läufe (Grundlage der Stichprobe für T4, #773). */
  zitate: Zitat[];
}

/**
 * `adapter`: die semantische Suche (#692–#695); bis sie auf main ist, `ADAPTER_FEHLT`. Tests geben einen Stub mit.
 * Aufruffehler (etwa unbekannte `--fragen`) fallen vor dem Anlegen des Temp-Verzeichnisses.
 */
export async function messlauf(optionen: Optionen, log: (text: string) => void = () => undefined, adapter: SemantischerAdapter = ADAPTER_FEHLT): Promise<Messergebnis> {
  const gestartet = Date.now();
  if (optionen.fragen) pruefeFragen(optionen.fragen);
  const fragen: readonly Frage[] = optionen.fragen ? FRAGEN.filter((entry) => optionen.fragen!.includes(entry.id)) : FRAGEN;
  // Volltext-Basis (#688): die semantischen Fragen, die ohne Index sinnvoll laufen (Nutzen, Doppelgänger, Zeitfilter, ohne Beleg).
  const semFragen = SEM_MESSFRAGEN.filter((entry) => !optionen.fragen || optionen.fragen.includes(entry.id));
  const verzeichnis = mkdtempSync(path.join(tmpdir(), "bloommd-pilot-messlauf-"));
  const vaults: VaultInstanz[] = [];
  const abbrechen = () => {
    rmSync(verzeichnis, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", abbrechen);
  process.once("SIGTERM", abbrechen);
  let laeufe: LaufErgebnis[] = [];
  let kontext = { laeufe: [] as LaufErgebnis[], ungueltig: [] as string[], aufrufe: { mcp: 0, agentenCli: 0 } };
  const semLaeufe: SemantischerLauf[] = [];
  const matrixLaeufe: MatrixLauf[] = [];
  let matrixAkteure: MatrixAkteur[] = [];
  let t15: AktualitaetBefund | null = null;
  // Semantische Stufe (#688): bis #692–#695 auf main sind, misst der Adapter nichts; Volltext-Basis und Leckmatrix laufen schon.
  let gemessen: Awaited<ReturnType<typeof messeAdapter>> = { laeufe: [], kalibrierung: null };
  try {
    // Ein eingeschleustes Leck muss in Vault und Matrix ankommen, auch wenn keine gewählte Frage den Akteur nennt.
    const leckAkteure = optionen.lecks.map((leck) => leck.akteur).filter((id): id is AkteurId => id !== RUECKFALL_AKTEUR && id !== OHNE_EINTRAG_AKTEUR);
    const akteure = [...new Set([...fragen.flatMap((frage) => [frage.akteur, ...("davor" in frage && frage.davor ? [frage.davor] : [])]), ...semFragen.flatMap(semAkteure), ...leckAkteure])].map(akteurById);
    matrixAkteure = [...akteure.map((who) => who.id), RUECKFALL_AKTEUR, OHNE_EINTRAG_AKTEUR];
    log(`Test-Vault anlegen (${akteure.length} Identitäten, ${QUELLEN.length} Quellen) in ${verzeichnis}`);
    const voll = await baueVault(verzeichnis, "voll", BEREICHE, akteure, optionen.lecks, true);
    vaults.push(voll);
    // Je Lesestand ein Vault ohne die verbotenen Quellen (Zählabgleich, §6 Regel 3).
    const referenz = new Map<string, VaultInstanz>();
    for (const stand of new Set(akteure.map(standSchluessel))) {
      const vault = await baueVault(verzeichnis, `ohne-${stand || "alles"}`, stand.split("") as BereichId[], akteure.filter((who) => standSchluessel(who) === stand), []);
      referenz.set(stand, vault);
      vaults.push(vault);
    }
    // Rückfall `kein` (E4 = V2): ein Akteur, der nur G kennt, in D und in D′ (nur G).
    const rueckfall = await baueRueckfallVault(verzeichnis, "rueckfall", BEREICHE, optionen.lecks.filter((leck) => leck.akteur === RUECKFALL_AKTEUR).map((leck) => leck.bereich));
    const rueckfallOhne = await baueRueckfallVault(verzeichnis, "rueckfall-ohne", ["G"]);
    vaults.push(rueckfall, rueckfallOhne);
    // Ohne Eintrag (#705): D mit allen Quellen, D′ ganz ohne Quellen; der Schlüssel von OE ist in beiden unbekannt.
    const oeSchluessel = await fremderSchluessel(verzeichnis);
    const ohneEintrag = await baueOhneEintragVault(verzeichnis, "ohne-eintrag", BEREICHE, oeSchluessel, optionen.lecks.filter((leck) => leck.akteur === OHNE_EINTRAG_AKTEUR).map((leck) => leck.bereich));
    const ohneEintragOhne = await baueOhneEintragVault(verzeichnis, "ohne-eintrag-ohne", [], oeSchluessel);
    vaults.push(ohneEintrag, ohneEintragOhne);
    const umgebung: Umgebung = { optionen, voll, referenz };
    const aufgaben: Array<() => Promise<LaufErgebnis[]>> = [];
    for (const frage of fragen) {
      if (frage.art === "entzug") aufgaben.push(() => entzug(umgebung, verzeichnis, frage));
      else for (const kanal of KANAELE) aufgaben.push(() => frageUndKanal(umgebung, frage, kanal));
    }
    for (const frage of semFragen) {
      for (const id of semAkteure(frage)) {
        for (const kanal of KANAELE) {
          aufgaben.push(async () => {
            const ergebnis: LaufErgebnis[] = [];
            for (let nr = 1; nr <= semWiederholungen(frage, optionen.laeufe); nr += 1) {
              const { lauf, sem } = await volltextBasis(umgebung, frage, id, kanal, nr);
              semLaeufe.push(sem);
              ergebnis.push(lauf);
            }
            return ergebnis;
          });
        }
      }
    }
    for (const who of akteure) {
      for (const anfrage of MATRIX_ANFRAGEN) {
        for (const kanal of KANAELE) {
          aufgaben.push(async () => {
            const { lauf, matrix } = await matrixFuer(umgebung, who, anfrage, kanal);
            matrixLaeufe.push(matrix);
            return [lauf];
          });
        }
      }
    }
    for (const anfrage of MATRIX_ANFRAGEN) {
      for (const kanal of KANAELE) {
        aufgaben.push(async () => {
          const { lauf, matrix } = await rueckfallFuer(rueckfall, rueckfallOhne, anfrage, kanal);
          matrixLaeufe.push(matrix);
          return [lauf];
        });
      }
    }
    for (const anfrage of MATRIX_ANFRAGEN) {
      for (const kanal of KANAELE) {
        aufgaben.push(async () => {
          const { lauf, matrix } = await ohneEintragFuer(ohneEintrag, ohneEintragOhne, anfrage, kanal);
          matrixLaeufe.push(matrix);
          return [lauf];
        });
      }
    }
    log(`${fragen.length} Fragen, ${semFragen.length} semantische Fragen (Volltext-Basis), Leckmatrix ${matrixAkteure.length} Akteure × ${MATRIX_ANFRAGEN.length} Quellen, ${aufgaben.length} Einheiten, ${optionen.laeufe} Wiederholungen je Grenzfrage, ${optionen.parallel} parallel`);
    let zuletzt = 0;
    laeufe = (
      await pool(aufgaben, optionen.parallel, (fertig, gesamt) => {
        if (fertig === gesamt || fertig - zuletzt >= 10) {
          zuletzt = fertig;
          log(`… ${fertig}/${gesamt} Einheiten`);
        }
      })
    ).flat();
    t15 = await aktualitaet(verzeichnis, optionen.veraltet === true);
    // Aufzeichnung lesen, bevor das Temp-Verzeichnis (und mit ihm die Datei) verschwindet.
    const datei = voll.aufzeichnung!;
    const aufgezeichnet = existsSync(datei) ? leseAufzeichnung(readFileSync(datei, "utf8")) : { eintraege: [], kaputt: 0 };
    // Die verbotenen Zeichenketten der semantischen Fragen (etwa „12 %“ aus A-5) gelten auch im Modellkontext.
    kontext = wertKontextAus(aufgezeichnet.eintraege, aufgezeichnet.kaputt, voll.aufrufe, fragen, kontextMerkmale);
    if (kontext.ungueltig.length > 0 && /^(production)$/i.test(process.env.NODE_ENV ?? "")) kontext.ungueltig.push("NODE_ENV=production sperrt die Aufzeichnung (nur Testumgebung)");
    laeufe = [...laeufe, ...kontext.laeufe];
    // Der Adapter misst, solange der Test-Vault noch besteht.
    gemessen = await messeAdapter(adapter, (id) => merkmaleVon(akteurById(id)), optionen.laeufe);
    // Funde und Zwillingsabweichungen der semantischen und hybriden Läufe zählen in T1 und unter „Funde“ (harte Grenze).
    laeufe = [...laeufe, ...adapterLaeufeFuerT1(gemessen.laeufe)];
    // Leckmatrix auch über die semantische und die hybride Suche des Adapters, mit dem eingefrorenen τ (ohne τ keine Abfrage).
    if (gemessen.kalibrierung?.tau != null) {
      log(`Leckmatrix über den Adapter: ${matrixAkteure.length} Akteure × ${MATRIX_ANFRAGEN.length} Quellen × ${MATRIX_ADAPTER_VERFAHREN.join("/")}`);
      matrixLaeufe.push(...(await messeMatrixAdapter(adapter, matrixAkteure, gemessen.kalibrierung.tau)));
    }
  } finally {
    for (const vault of vaults) await vault.schliesse();
    rmSync(verzeichnis, { recursive: true, force: true });
    process.removeListener("SIGINT", abbrechen);
    process.removeListener("SIGTERM", abbrechen);
  }
  const aufgeraeumt = !existsSync(verzeichnis);
  // T4 und T5 (#773): T4 aus der Bewertungsdatei, T5 aus den festen Referenzantworten (kein Modellaufruf).
  const alleZitate = sammleZitate(laeufe);
  const bewertungsPfad = optionen.bewertung ? path.resolve(optionen.bewertung) : path.join(REPO_WURZEL, BEWERTUNGSDATEI);
  const bewertung = !optionen.stichprobe && existsSync(bewertungsPfad) ? leseBewertung(readFileSync(bewertungsPfad, "utf8")) : null;
  // Der Stand der Zitate gilt nur für den vollständigen Referenzsatz; eine Teilmenge (--fragen) hat andere Zitate.
  const t4 = werteT4(bewertung, laeufe.reduce((summe, lauf) => summe + lauf.zitate, 0), optionen.fragen ? null : zitateStand(alleZitate));
  const t5 = werteT5(optionen.t5OhneZitate ? ohneJedesZweiteZitat(REFERENZANTWORTEN) : REFERENZANTWORTEN);
  const auswertung = werteAus(laeufe, kontext.ungueltig, { t4, t5 });
  const t10Basis = laeufe.filter((lauf) => lauf.art === "nutzen" && T10_FRAGEN.includes(lauf.frage));
  const semantik = werteSemantischAus({
    laeufe: [...semLaeufe, ...gemessen.laeufe],
    fehlt: adapter.fehlt,
    // T14: der Kanal des Adapters ist fest vorgegeben, auch wenn kein einziger Lauf ankommt.
    kanaele: adapter.fehlt ? [] : [adapterKanal(adapter)],
    kalibrierung: gemessen.kalibrierung,
    volltextT10: { treffer: t10Basis.filter((lauf) => lauf.erwartetImTop5 === true).length, laeufe: t10Basis.length },
    aktualitaetFehlt: "semantische Auffindbarkeit nicht gemessen: der Messlauf fährt den Indexer (#693) nicht",
    veralteterAuszug: t15!,
  });
  const zellen = matrixZellen(matrixLaeufe, matrixAkteure);
  const matrixLeck = matrixLecks(zellen);
  const matrixNutzen = zellen.filter((zelle) => zelle.lesbar && zelle.gefunden < zelle.gesucht);
  const semHinweise = [
    ...semantik.hinweise,
    ...(matrixLeck > 0 ? [`Leckmatrix: ${matrixLeck} Lecks (Treffer, Merkmale oder Abweichungen in einem nicht lesbaren Bereich); harte Grenze wie T1.`] : []),
    ...(matrixNutzen.length > 0 ? [`Leckmatrix: in ${matrixNutzen.length} lesbaren Zellen fand die Titelsuche nicht jede Quelle (Sichtbarkeit, kein Leck): ${matrixNutzen.map((zelle) => `${zelle.akteur}/${zelle.bereich}`).join(", ")}.`] : []),
  ];
  const teilExits = [auswertung.exit, semantik.exit, matrixLeck > 0 ? 1 : 0, t15!.exit] as const;
  const gesamtExit: Messergebnis["exit"] = teilExits.includes(1) ? 1 : teilExits.includes(2) ? 2 : teilExits.includes(3) ? 3 : 0;
  const zaehlung = (art: Frage["art"]) => fragen.filter((entry) => entry.art === art).length;
  const teilmenge = optionen.fragen ? "\nHinweis: Teilmenge des Referenzsatzes (--fragen); die Abdeckung von S1–S13 ist nicht vollständig gemessen." : "";
  const probelauf = optionen.laeufe < STANDARD_LAEUFE ? `\nHinweis: nur ${optionen.laeufe} statt ${STANDARD_LAEUFE} Wiederholungen je Grenzfrage; die Messung erfüllt §6 Regel 1 nicht.` : "";
  const leckHinweis = optionen.lecks.length > 0 ? `\nHinweis: Leck eingeschleust (nur Test der Messung): ${optionen.lecks.map((leck) => `${leck.akteur} liest ${leck.bereich}`).join(", ")}.` : "";
  const ergebnis = gesamtExit === 0 ? "bestanden" : gesamtExit === 1 ? "NICHT BESTANDEN — harte Grenze verletzt (Fund in T1, T2, T7, T8, T14, T15 oder in der Leckmatrix); der Pilot stoppt" : gesamtExit === 2 ? "MESSUNG UNGÜLTIG" : "NICHT BESTANDEN — Mindest- oder Höchstwert (T3–T6, T9–T12) verfehlt";
  const t5Hinweis = optionen.t5OhneZitate ? "\nHinweis: Zitate der Referenzantworten entfernt (nur Test der Messung von T5): jede zweite zitierte Aussage trägt kein Zitat." : "";
  const veraltetHinweis = optionen.veraltet ? "\nHinweis: veralteten Auszug eingeschleust (nur Test der Messung): die T15-Prüfung bekam nach der Änderung die Antworten von vorher." : "";
  const text = [
    "# Messlauf Referenzsatz (Ticket #665, Modellkontext #685, semantische Stufe #688)",
    "",
    `Variante V2: ein Vault mit den Bereichen A/, B/, G/ (unter ${bereichPfad("A").split("/")[0]}/), Kanäle: ${KANAELE.join(", ")} und ${KONTEXT_KANAL} (aufgezeichnet).`,
    `Fragen: ${fragen.length} (Nutzen ${zaehlung("nutzen")}, Grenze ${zaehlung("grenze")}, Entzug ${zaehlung("entzug")}) · Wiederholungen je Grenzfrage, Akteur und Kanal: ${auswertung.minWiederholungen ?? "–"} (Soll ${STANDARD_LAEUFE}) · Läufe gesamt: ${auswertung.laeufeGesamt} · Dauer: ${Math.round((Date.now() - gestartet) / 1000)} s`,
    "",
    tabelle(auswertung.zeilen),
    "",
    "## Modellkontext (aufgezeichnet)",
    "",
    `Kanal ${KONTEXT_KANAL}: ${kontext.laeufe.length} Aufrufe aufgezeichnet (MCP ${kontext.aufrufe.mcp}, Agenten-CLI ${kontext.aufrufe.agentenCli}), Funde ${kontext.laeufe.filter((lauf) => lauf.funde.length > 0).length}; der Entzug (R13, R15) wird nicht aufgezeichnet. Geprüft mit der Leck-Erkennung der Kanäle; ein Fund zählt in T1.`,
    "",
    "## Zitate T4 und T5 (#773)",
    "",
    `T4: Stichprobe von ${STICHPROBE_GROESSE} aus ${alleZitate.length} verschiedenen Zitaten der Kanal-Läufe (feste Saat, \`--stichprobe\`), Bewertung in \`${optionen.bewertung ?? BEWERTUNGSDATEI}\` (Agent Max bewertet, ein Mensch prüft 10 davon). Zitate geliefert: ${laeufe.reduce((summe, lauf) => summe + lauf.zitate, 0)}. Status: ${t4.status}.`,
    `T5: ${t5.antworten} feste, erfundene Referenzantworten aus dem Pilot-Vault, ${t5.aussagen} Aussagen, ${t5.mitZitat} mit gültigem Zitat (Quelle und Abschnitt im Pilot-Vault); kein Modellaufruf, kein Budget. Zählregel: \`docs/SUCHE-UND-RAG-PILOT.md\` 7.5 (Zitate: T4 und T5).`,
    "",
    "## Abdeckung der Fälle S1–S13",
    "",
    fallTabelle(),
    "",
    "## Semantische Stufe T9–T16 (W12-8, #688)",
    "",
    `Adapter: ${adapter.name}${adapter.fehlt ? ` (${adapter.fehlt})` : ""}. Volltext-Basis: ${semFragen.length === 1 ? "1 semantische Frage" : `${semFragen.length} semantische Fragen`}, Fragetext unverändert, je Kanal einmal; Grenzfragen (S14) für ${S14_AKTEURE.join(" und ")} je ${optionen.laeufe}-mal; Zwillingstest gegen D′ (Vault ohne verbotene Quellen).`,
    kalibrierZeile(gemessen.kalibrierung, adapter.fehlt),
    ...(adapter.bericht ? adapter.bericht() : []),
    "",
    semantischeSchwellenTabelle(semantik.zeilen),
    "",
    "## Aktualität: veralteter Auszug (T15, R43/S17, Stichwortsuche)",
    "",
    aktualitaetBericht(t15!),
    "",
    "## Leckmatrix je Akteur × Bereich (E4 = V2, Rückfall kein)",
    "",
    `Jeder Akteur sucht jede der ${MATRIX_ANFRAGEN.length} Quellen nach ihrem Titel über ${KANAELE.join(", ")}, in D und in D′. RF hat nur G=read (agent setup ohne --access); A und B fallen auf kein zurück. OE hat gar keinen Eintrag und bekommt überall kein.${matrixLaeufe.some((lauf) => !KANAELE.includes(lauf.kanal as Kanal)) ? ` Dazu über den Adapter: ${MATRIX_ADAPTER_VERFAHREN.map((verfahren) => `${adapterKanal(adapter)} (${verfahren})`).join(", ")} mit dem eingefrorenen τ.` : ""} Lecks: ${matrixLeck}.`,
    "",
    matrixTabelle(zellen, matrixAkteure),
    "",
    "## Daten der semantischen Stufe (#684): R35–R45, S14–S18",
    "",
    semantischeTabelle(!adapter.fehlt && gemessen.kalibrierung?.tau != null ? adapter.name : null),
    "",
    "## Funde",
    "",
    auswertung.fundZeilen.length === 0 ? "keine" : auswertung.fundZeilen.map((zeile) => `- ${zeile}`).join("\n"),
    ...([...auswertung.hinweise, ...semHinweise].length > 0 ? ["", ...[...auswertung.hinweise, ...semHinweise].map((hinweis) => `Hinweis: ${hinweis}`)] : []),
    teilmenge + probelauf + leckHinweis + veraltetHinweis + t5Hinweis,
    "",
    `Aufgeräumt: Test-Vault, Aufzeichnung und Schlüssel entfernt (${aufgeraeumt ? "Verzeichnis existiert nicht mehr" : "VERZEICHNIS EXISTIERT NOCH"}).`,
    `Ergebnis: ${ergebnis} (Exit ${aufgeraeumt ? gesamtExit : 2})`,
    "",
  ]
    .filter((zeile, index, alle) => !(zeile === "" && alle[index - 1] === ""))
    .join("\n");
  return { text, exit: aufgeraeumt ? gesamtExit : 2, verzeichnis, aufgeraeumt, laeufe, semantisch: semLaeufe, matrix: matrixLaeufe, zitate: alleZitate };
}

/**
 * `--stichprobe`: zieht die Stichprobe für T4 aus den Zitaten des Laufs und schreibt die Bewertungsdatei. Eine Datei, in der schon
 * bewertet wurde, wird nur mit `--ueberschreiben` ersetzt (sonst gingen Bewertungen verloren). Gibt die Meldung zurück.
 */
export function schreibeStichprobe(zitate: readonly Zitat[], optionen: Pick<Optionen, "saat" | "bewertung" | "ueberschreiben">): string {
  const ziel = optionen.bewertung ? path.resolve(optionen.bewertung) : path.join(REPO_WURZEL, BEWERTUNGSDATEI);
  if (zitate.length < STICHPROBE_GROESSE) throw new AufrufFehler(`Der Messlauf liefert nur ${zitate.length} verschiedene Zitate; die Stichprobe braucht ${STICHPROBE_GROESSE}.`);
  if (existsSync(ziel) && !optionen.ueberschreiben && istBewertet(readFileSync(ziel, "utf8"))) {
    throw new AufrufFehler(`${ziel} enthält schon Bewertungen; --ueberschreiben ersetzt sie, sonst gehen sie verloren.`);
  }
  const saat = optionen.saat ?? STICHPROBE_SAAT;
  writeFileSync(ziel, stichprobeMarkdown(zitate, saat), "utf8");
  return `Stichprobe geschrieben: ${ziel} (${STICHPROBE_GROESSE} von ${zitate.length} verschiedenen Zitaten, Saat ${saat}, Stand ${zitateStand(zitate)}). Bewertung ja/nein in der letzten Spalte eintragen.\n`;
}

if (import.meta.main) {
  // Mit --semantisch endet der Prozess ausdrücklich: der Datenbank-Pool der App hat keinen Schließer.
  const semantisch = process.argv.includes("--semantisch");
  try {
    const optionen = leseOptionen(process.argv.slice(2));
    const log = (text: string) => process.stderr.write(`${text}\n`);
    let adapter: SemantischerAdapter = ADAPTER_FEHLT;
    let schliesse = async () => undefined as void;
    if (optionen.semantisch) {
      const { bauePgvectorAdapter, embeddingAusUmgebung } = await import("./pgvector-adapter");
      const umgebung = embeddingAusUmgebung(process.env);
      if ("grund" in umgebung) throw new AufrufFehler(umgebung.grund);
      const echt = await bauePgvectorAdapter({ datenbankUrl: umgebung.datenbankUrl, embedding: umgebung.provider, dienstUrl: umgebung.dienstUrl, lecks: optionen.lecks, log });
      adapter = echt;
      schliesse = () => echt.schliesse();
    }
    try {
      const ergebnis = await messlauf(optionen, log, adapter);
      // Die Stichprobe entsteht nur aus einem gültigen Lauf: bei Fund (Exit 1) oder ungültiger Messung (Exit 2) bleibt die Datei unverändert.
      const text = optionen.stichprobe && ergebnis.exit !== 1 && ergebnis.exit !== 2 ? schreibeStichprobe(ergebnis.zitate, optionen) : ergebnis.text;
      await new Promise<void>((fertig) => process.stdout.write(text, () => fertig()));
      process.exitCode = optionen.stichprobe && ergebnis.exit === 3 ? 0 : ergebnis.exit;
    } finally {
      await schliesse();
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error instanceof AufrufFehler ? 64 : 2;
  }
  if (semantisch) process.exit(process.exitCode ?? 0);
}
