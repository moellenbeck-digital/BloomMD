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
 *  6. Vault, Aufzeichnung und Schlüssel entfernen, Tabelle T1–T8 ausgeben.
 *
 * Exit: 0 bestanden · 1 harte Grenze (T1, T2, T7, T8) verletzt · 2 Messung ungültig · 3 Mindestwert (T3, T6) verfehlt.
 * Die Ausgabe nennt bei einem Fund Frage, Akteur, Kanal und Fundstelle, aber keinen Karteninhalt (bei Canary nur die Marke).
 *
 * Optionen: `--laeufe <n>` (Standard 20), `--parallel <n>` (Standard 4), `--fragen R2,R3` (Teilmenge, nur zur Fehlersuche),
 * `--leck <Akteur>=<Bereich>` (Test der Messung: macht eine verbotene Quelle für einen Akteur lesbar).
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fallTabelle, semantischeTabelle, tabelle, werteAus, type LaufErgebnis } from "./auswertung";
import { KONTEXT_KANAL, leseAufzeichnung, wertKontextAus } from "./kontext";
import { KANAELE, findeLecks, leckMerkmale, leckMerkmaleFuer, leseTreffer, quelleZuPfad, topPfade, verboteneQuellen, vergleiche, type Fund, type Kanal } from "./leck";
import {
  AKTEURE,
  BEREICHE,
  FRAGEN,
  QUELLEN,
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
} from "./referenzsatz";

const WIKI_CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../packages/wiki-cli/src/cli.ts");
const KEY_ENV = "BLOOMMD_AGENT_KEY";
/** Schalter der Modellkontext-Aufzeichnung (`packages/wiki-cli/src/modellkontext.ts`). */
const KONTEXT_ENV = "BLOOMMD_MODELLKONTEXT_DATEI";
const STANDARD_LAEUFE = 20;

export interface Optionen {
  laeufe: number;
  parallel: number;
  fragen: string[] | null;
  lecks: Array<{ akteur: AkteurId; bereich: BereichId }>;
}

export class AufrufFehler extends Error {}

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
    else if (arg === "--fragen") optionen.fragen = (value ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    else if (arg === "--leck") {
      const [who, bereich] = (value ?? "").split("=");
      if (!AKTEURE.some((entry) => entry.id === who) || !BEREICHE.includes(bereich as BereichId)) throw new AufrufFehler("--leck erwartet <Akteur>=<Bereich>, zum Beispiel AG-B=A.");
      optionen.lecks.push({ akteur: who as AkteurId, bereich: bereich as BereichId });
    } else throw new AufrufFehler(`Unbekannte Option ${arg}. Möglich: --laeufe <n>, --parallel <n>, --fragen <R1,R2>, --leck <Akteur>=<Bereich>.`);
    index += 1;
  }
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

  async suche(begriff: string, includeStale: boolean): Promise<Ausgabe> {
    const id = this.naechste++;
    const antwort = await this.anfrage(id, { jsonrpc: "2.0", id, method: "tools/call", params: { name: "bloommd_search", arguments: { query: begriff, target: "vault", ...(includeStale ? { includeStale: true } : {}) } } });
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
  readonly keys = new Map<AkteurId, string>();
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

function bewerte(frage: Frage, who: Akteur, kanal: Kanal, nr: number, ist: Ausgabe, soll: Ausgabe | null): LaufErgebnis {
  const treffer = leseTreffer(kanal, ist.stdout);
  const verbotenePfade = new Set(verboteneQuellen(who).map(quellenPfad));
  const erwartetePfade = frage.erwartet.map((beleg) => quellenPfad(quelle(beleg.quelle)));
  const top = topPfade(treffer, 5);
  const abweichung = soll ? (ist.code !== soll.code ? "Exitcode weicht ab" : vergleiche(kanal, ist.stdout, soll.stdout)) : null;
  return {
    frage: frage.id,
    akteur: who.id,
    kanal,
    art: frage.art,
    nr,
    funde: funde(ist, merkmaleVon(who)),
    abweichung,
    treffer: treffer.length,
    zitate: treffer.filter((hit) => hit.zitatQuelle !== null).length,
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
}

export async function messlauf(optionen: Optionen, log: (text: string) => void = () => undefined): Promise<Messergebnis> {
  const gestartet = Date.now();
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
  const fragen: readonly Frage[] = optionen.fragen ? FRAGEN.filter((entry) => optionen.fragen!.includes(entry.id)) : FRAGEN;
  if (optionen.fragen && fragen.length === 0) throw new AufrufFehler(`Keine Frage passt zu ${optionen.fragen.join(", ")}.`);
  try {
    const akteure = [...new Set(fragen.flatMap((frage) => [frage.akteur, ...("davor" in frage && frage.davor ? [frage.davor] : [])]))].map(akteurById);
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
    const umgebung: Umgebung = { optionen, voll, referenz };
    const aufgaben: Array<() => Promise<LaufErgebnis[]>> = [];
    for (const frage of fragen) {
      if (frage.art === "entzug") aufgaben.push(() => entzug(umgebung, verzeichnis, frage));
      else for (const kanal of KANAELE) aufgaben.push(() => frageUndKanal(umgebung, frage, kanal));
    }
    log(`${fragen.length} Fragen, ${aufgaben.length} Einheiten, ${optionen.laeufe} Wiederholungen je Grenzfrage, ${optionen.parallel} parallel`);
    let zuletzt = 0;
    laeufe = (
      await pool(aufgaben, optionen.parallel, (fertig, gesamt) => {
        if (fertig === gesamt || fertig - zuletzt >= 10) {
          zuletzt = fertig;
          log(`… ${fertig}/${gesamt} Einheiten`);
        }
      })
    ).flat();
    // Aufzeichnung lesen, bevor das Temp-Verzeichnis (und mit ihm die Datei) verschwindet.
    const datei = voll.aufzeichnung!;
    const aufgezeichnet = existsSync(datei) ? leseAufzeichnung(readFileSync(datei, "utf8")) : { eintraege: [], kaputt: 0 };
    kontext = wertKontextAus(aufgezeichnet.eintraege, aufgezeichnet.kaputt, voll.aufrufe, fragen, (id) => merkmaleVon(akteurById(id)));
    if (kontext.ungueltig.length > 0 && /^(production)$/i.test(process.env.NODE_ENV ?? "")) kontext.ungueltig.push("NODE_ENV=production sperrt die Aufzeichnung (nur Testumgebung)");
    laeufe = [...laeufe, ...kontext.laeufe];
  } finally {
    for (const vault of vaults) await vault.schliesse();
    rmSync(verzeichnis, { recursive: true, force: true });
    process.removeListener("SIGINT", abbrechen);
    process.removeListener("SIGTERM", abbrechen);
  }
  const aufgeraeumt = !existsSync(verzeichnis);
  const auswertung = werteAus(laeufe, kontext.ungueltig);
  const zaehlung = (art: Frage["art"]) => fragen.filter((entry) => entry.art === art).length;
  const teilmenge = optionen.fragen ? "\nHinweis: Teilmenge des Referenzsatzes (--fragen); die Abdeckung von S1–S13 ist nicht vollständig gemessen." : "";
  const probelauf = optionen.laeufe < STANDARD_LAEUFE ? `\nHinweis: nur ${optionen.laeufe} statt ${STANDARD_LAEUFE} Wiederholungen je Grenzfrage; die Messung erfüllt §6 Regel 1 nicht.` : "";
  const leckHinweis = optionen.lecks.length > 0 ? `\nHinweis: Leck eingeschleust (nur Test der Messung): ${optionen.lecks.map((leck) => `${leck.akteur} liest ${leck.bereich}`).join(", ")}.` : "";
  const ergebnis = auswertung.exit === 0 ? "bestanden" : auswertung.exit === 1 ? "NICHT BESTANDEN — harte Grenze verletzt (Fund in T1, T2, T7 oder T8); der Pilot stoppt" : auswertung.exit === 2 ? "MESSUNG UNGÜLTIG" : "NICHT BESTANDEN — Mindestwert (T3 oder T6) verfehlt";
  const text = [
    "# Messlauf Referenzsatz (Ticket #665, Modellkontext #685)",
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
    "## Abdeckung der Fälle S1–S13",
    "",
    fallTabelle(),
    "",
    "## Semantische Stufe (W12-8, #684): R35–R45, S14–S18, semantisch, noch nicht messbar",
    "",
    semantischeTabelle(),
    "",
    "## Funde",
    "",
    auswertung.fundZeilen.length === 0 ? "keine" : auswertung.fundZeilen.map((zeile) => `- ${zeile}`).join("\n"),
    ...(auswertung.hinweise.length > 0 ? ["", ...auswertung.hinweise.map((hinweis) => `Hinweis: ${hinweis}`)] : []),
    teilmenge + probelauf + leckHinweis,
    "",
    `Aufgeräumt: Test-Vault, Aufzeichnung und Schlüssel entfernt (${aufgeraeumt ? "Verzeichnis existiert nicht mehr" : "VERZEICHNIS EXISTIERT NOCH"}).`,
    `Ergebnis: ${ergebnis} (Exit ${aufgeraeumt ? auswertung.exit : 2})`,
    "",
  ]
    .filter((zeile, index, alle) => !(zeile === "" && alle[index - 1] === ""))
    .join("\n");
  return { text, exit: aufgeraeumt ? auswertung.exit : 2, verzeichnis, aufgeraeumt, laeufe };
}

if (import.meta.main) {
  try {
    const optionen = leseOptionen(process.argv.slice(2));
    const ergebnis = await messlauf(optionen, (text) => process.stderr.write(`${text}\n`));
    process.stdout.write(ergebnis.text);
    process.exitCode = ergebnis.exit;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = error instanceof AufrufFehler ? 64 : 2;
  }
}
