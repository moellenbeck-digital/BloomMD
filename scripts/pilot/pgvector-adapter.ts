/**
 * Ein echter `SemantischerAdapter` für den Messlauf (Ticket #689, W12-9): BGE-M3 int8 über den Embedding-Dienst
 * (`deploy/local/embedding/server.py`), Index in pgvector, Suche über den echten Pfad der App.
 *
 * Nur für die Messung, nur gegen eine Wegwerf-Datenbank (`BLOOMMD_PILOT_DATABASE_URL`): der Adapter migriert sie, legt einen
 * erfundenen Eigentümer, Workspaces, Agenten-Token und Karten an und schreibt Chunks in `bloom_embedding_chunks`. Darum prüft
 * er die URL vor jeder Verbindung (`pruefePilotDatenbank`): Host nur Loopback, Datenbankname mit `pilot` oder `test`.
 *
 * Testlader statt Indexer (der Messlauf fährt den Indexer aus #693 nicht): jede Karte wird mit `chunkMap` (packages/core/src/chunking.ts) zerlegt,
 * jeder Chunk mit dem Adapter aus packages/core/src/embedding.ts eingebettet und mit `chunkContentHash` geschrieben, so wie die
 * Zitatprüfung (#695) es erwartet. Anders als der spätere Indexer: einmal beim Start, ohne Warteschlange, ohne Versionswechsel,
 * ohne Löschen; T13 bleibt deshalb „nicht messbar“, T15 ist nur für die Stichwortsuche gemessen (`aktualitaet.ts`).
 *
 * Gesucht wird über `KnowledgeService.search` (mode `semantic` / `hybrid`) mit dem Agenten-Token des Akteurs über die echten
 * Routen der App (wie tests/integration/hybrid-search-db.integration.test.ts) und `createSemanticBackend` → `semanticSearch` mit
 * Rechtefilter (E4 = V2). Personen (P-A, P-B, P-V) sind wie im Messlauf Test-Agenten mit Soll-Umfang: ein Mitglied sieht in der
 * Cloud den ganzen Workspace, die Bereichsrechte gibt es nur für Token.
 *
 * Ein Modell für Index und Abfrage: der Adapter merkt sich Modell-ID und Dimension des Index und bricht ab, wenn eine Abfrage mit
 * einer anderen Modell-ID oder Dimension kommt (`pruefeModell`). Die Modell-ID ist nur eine Einstellung des Adapters; was der
 * Dienst wirklich rechnet, zeigt `/v1/models`. Darum muss der Dienst vor dem Index das Modell melden, das zur Modell-ID gehört
 * (`DIENST_MODELL`, `bge-m3-int8:1024` → `BAAI/bge-m3`), sonst `ModellFehler` (`pruefeDienstModell`). Nach der Messung wird
 * `/v1/models` noch einmal gelesen; ändert sich die Liste, ist die Messung ungültig.
 *
 * Ähnlichkeitswerte (F9) rechnet der Adapter nur für die Kalibrierung, im Speicher, aus den Vektoren, die er selbst geschrieben
 * hat (die Chunk-Tabelle liest nur `semantic-search.ts`); sie verlassen den Messlauf nie.
 */
import { mkdtempSync, rmSync } from "node:fs";
import postgres from "../../apps/app/node_modules/postgres";
import { arch, cpus, platform, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { cloudAreaOf, cloudFilenameFromPath } from "../../packages/core/src/agent-ledger";
import { chunkContentHash, chunkMap } from "../../packages/core/src/chunking";
import { EMBEDDING_COLUMN_DIMENSION, embeddingProviderFromEnv, type EmbeddingProvider } from "../../packages/core/src/embedding";
import { SEMANTIC_NOT_AVAILABLE_HINT } from "../../packages/core/src/hybrid-ranking";
import { knowledgeStaleMark } from "../../packages/core/src/knowledge";
import { readBoundaryFromRights } from "../../packages/core/src/read-boundary";
import { AKTEURE, BEREICHE, QUELLEN, bereichPfad, quelleMarkdown, quellenPfad, type AkteurId, type BereichId, type Recht } from "./referenzsatz";
import { OHNE_EINTRAG_AKTEUR, RUECKFALL_AKTEUR, matrixLesbar, type MatrixAkteur, type SemanticTreffer, type SemantischeAnfrage, type SemantischeAntwort, type SemantischerAdapter } from "./semantisch";

/** Die Umgebungsvariable der Wegwerf-Datenbank; nie die Datenbank einer laufenden App. */
export const PILOT_DB_ENV = "BLOOMMD_PILOT_DATABASE_URL";

export class ModellFehler extends Error {}

/** Die Datenbank-URL zeigt nicht sicher auf eine Wegwerf-Datenbank; der Adapter verbindet sich nicht. */
export class PilotDatenbankFehler extends Error {}

/** Loopback-Hosts, die postgres.js 3.4.9 aus einer URL richtig liest (`[::1]` liest es als Host `[`, darum nicht dabei). */
const LOOPBACK = new Set(["127.0.0.1", "localhost"]);
/** `pilot` oder `test` als eigenes Wort im Datenbanknamen (`pilot`, `bloommd_test`, `pilot-689`), nicht als Teil (`contest`). */
const WEGWERF_NAME = /(?:^|[_-])(?:pilot|test)(?:[_-]|$)/i;

/**
 * Schutz vor einer falschen `BLOOMMD_PILOT_DATABASE_URL`: der Adapter migriert jede Datenbank, auf die sie zeigt, und schreibt
 * Nutzer, Workspaces und Token hinein. Erlaubt ist nur ein Loopback-Host (127.0.0.1, localhost) und ein Datenbankname mit
 * `pilot` oder `test` als eigenem Wort. Gibt den Grund zurück oder `null`. Geprüft wird nur die URL, ohne Verbindung: so bricht
 * der Lauf ab, bevor etwas migriert wird.
 *
 * postgres.js 3.4.9 liest die URL anders als `new URL`; alle drei Verbindungen des Adapters (eigene, App über `DATABASE_URL`,
 * Sync-Persistenz) geben die Zeichenkette an postgres.js. Darum prüft die Funktion in drei Schritten:
 * 1. Rohe Zeichenkette, vor `new URL`: Schema `postgres://` oder `postgresql://`, keine Abfrage (`?`), kein `#`, keine Leer-
 *    oder Steuerzeichen, höchstens ein `@` vor dem Pfad (postgres.js trennt am ersten `@`, `new URL` am letzten), kein `,` in
 *    der Host-Angabe (postgres.js liest das als mehrere Hosts). Jede
 *    Abfrage ist verboten: postgres.js schickt unbekannte Parameter in die StartupMessage (`?database=` ersetzt den Namen aus dem
 *    Pfad, `?hostaddr=`, `?options=`), und `sslmode` braucht eine Loopback-Datenbank nicht.
 * 2. `new URL`: gültig, Host 127.0.0.1 oder localhost.
 * 3. Was postgres.js selbst daraus liest (`postgres(url).options`, ohne Verbindung): genau ein Host, Loopback, kein Socket-Pfad,
 *    Port und Datenbankname wie bei `new URL`, keine Verbindungsparameter außer `application_name`. Der Name wird an dem Wert
 *    geprüft, den postgres.js schickt.
 * Die Schritte 1 und 3 sind doppelt: Schritt 3 fängt, was eine andere Lesart von postgres.js an Schritt 1 vorbeibringt.
 *
 * Warum Name statt „Datenbank leer“: Der Adapter löscht nichts; ein zweiter Lauf auf derselben Pilot-Datenbank wäre sonst
 * gesperrt, und die Test-Datenbank der CI (`bloommd_test`) füllen auch die Integrationstests. Eine Leer-Prüfung müsste sich
 * außerdem erst verbinden. Restrisiko: ein Port-Forward einer echten Datenbank auf 127.0.0.1, deren Name `pilot` oder `test`
 * enthält; das schließt die Prüfung nicht aus.
 */
export function pruefePilotDatenbank(datenbankUrl: string): string | null {
  // Schritt 1: die rohe Zeichenkette, so wie postgres.js sie zerlegt, vor `new URL`.
  if (!/^postgres(?:ql)?:\/\//i.test(datenbankUrl)) {
    try {
      new URL(datenbankUrl);
    } catch {
      return `${PILOT_DB_ENV} ist keine gültige URL.`;
    }
    return `${PILOT_DB_ENV} muss mit postgres:// beginnen.`;
  }
  if (/[?#]/.test(datenbankUrl)) return `${PILOT_DB_ENV} darf keine Abfrage-Parameter (?…) und kein # enthalten.`;
  if (/[\s\\\u0000-\u001f\u007f]/.test(datenbankUrl)) return `${PILOT_DB_ENV} darf keine Leer- oder Steuerzeichen und keinen \\ enthalten.`;
  const nachSchema = datenbankUrl.slice(datenbankUrl.indexOf("://") + 3);
  const autoritaet = nachSchema.split("/")[0]!;
  if (autoritaet.split("@").length > 2) return `${PILOT_DB_ENV} darf vor dem Host höchstens ein @ enthalten (@ im Passwort als %40 schreiben).`;
  if (autoritaet.slice(autoritaet.lastIndexOf("@") + 1).includes(",")) return `${PILOT_DB_ENV} muss genau einen Host nennen (kein , in der Host-Angabe).`;

  // Schritt 2: `new URL`.
  let url: URL;
  try {
    url = new URL(datenbankUrl);
  } catch {
    return `${PILOT_DB_ENV} ist keine gültige URL.`;
  }

  if (!LOOPBACK.has(url.hostname.toLowerCase())) return `${PILOT_DB_ENV} muss auf 127.0.0.1 oder localhost zeigen (Wegwerf-Datenbank auf dieser Maschine).`;

  // Schritt 3: was postgres.js 3.4.9 tatsächlich nutzen würde. `postgres()` verbindet erst bei der ersten Abfrage.
  const gelesen = postgres(datenbankUrl, { max: 1 });
  const optionen = gelesen.options as unknown as { host: string[]; port: number[]; path: string | false; database: string; connection: Record<string, unknown> };
  void gelesen.end({ timeout: 0 });
  if (optionen.host.length !== 1 || !LOOPBACK.has(String(optionen.host[0]).toLowerCase()) || optionen.path) {
    return `${PILOT_DB_ENV} muss genau einen Host nennen, 127.0.0.1 oder localhost (postgres.js liest ${JSON.stringify(optionen.host)}).`;
  }
  if (optionen.port[0] !== Number(url.port || 5432)) return `${PILOT_DB_ENV}: postgres.js liest Port ${optionen.port[0]}, die URL nennt ${url.port || 5432}.`;
  const zusatz = Object.keys(optionen.connection).filter((key) => key !== "application_name");
  if (zusatz.length > 0) return `${PILOT_DB_ENV} darf keine Verbindungsparameter setzen (${zusatz.join(", ")}).`;
  // postgres.js schickt den Pfad unverändert (nicht dekodiert); ohne Pfad nähme es PGDATABASE oder den Nutzer.
  const name = url.pathname.slice(1);
  if (!WEGWERF_NAME.test(name)) return `${PILOT_DB_ENV}: der Datenbankname muss „pilot“ oder „test“ als eigenes Wort enthalten (Wegwerf-Datenbank), nicht „${name || "(leer)"}“.`;
  if (optionen.database !== name) return `${PILOT_DB_ENV}: postgres.js liest den Datenbanknamen „${optionen.database}“, die URL nennt „${name}“.`;
  return null;
}

/** Welches Modell der Dienst unter `/v1/models` melden muss, damit die Modell-ID des Index stimmt. */
export const DIENST_MODELL: Readonly<Record<string, string>> = { "bge-m3-int8:1024": "BAAI/bge-m3" };

/**
 * Der Dienst rechnet das Modell, das die Modell-ID behauptet: `/v1/models` muss das zugehörige Modell aus `DIENST_MODELL`
 * nennen. Eine unbekannte Modell-ID ist auch ein Abbruch: ohne Zuordnung gäbe es nichts zu prüfen.
 */
export function pruefeDienstModell(modelId: string, dienstIds: readonly string[]): void {
  const erwartet = DIENST_MODELL[modelId];
  if (!erwartet) throw new ModellFehler(`Für die Modell-ID ${modelId} ist kein Dienstmodell bekannt (DIENST_MODELL); Messung abgebrochen.`);
  if (!dienstIds.includes(erwartet)) throw new ModellFehler(`/v1/models meldet ${dienstIds.join(", ") || "kein Modell"}, nicht ${erwartet} (Modell-ID ${modelId}); Messung abgebrochen.`);
}

/**
 * Index und Abfrage müssen von einem Modell stammen: gleiche Modell-ID, gleiche Dimension, Dimension = Spalte (1024).
 * Sonst bricht die Messung ab: `semanticSearch` vergliche sonst still nichts (`model_id` filtert) oder Unvergleichbares.
 */
export function pruefeModell(index: { modelId: string; dimension: number }, abfrage: { modelId: string; dimension: number }): void {
  if (index.modelId !== abfrage.modelId) throw new ModellFehler(`Modell-ID der Abfrage (${abfrage.modelId}) ist nicht die des Index (${index.modelId}); Messung abgebrochen.`);
  if (index.dimension !== EMBEDDING_COLUMN_DIMENSION || abfrage.dimension !== index.dimension) {
    throw new ModellFehler(`Dimension Index ${index.dimension}, Abfrage ${abfrage.dimension}, Spalte ${EMBEDDING_COLUMN_DIMENSION}; Messung abgebrochen.`);
  }
}

/** Kosinus-Ähnlichkeit; bleibt im Speicher (F9). */
export function kosinus(a: readonly number[], b: readonly number[]): number {
  let skalar = 0;
  let na = 0;
  let nb = 0;
  for (let index = 0; index < a.length; index += 1) {
    skalar += a[index]! * b[index]!;
    na += a[index]! * a[index]!;
    nb += b[index]! * b[index]!;
  }
  return na > 0 && nb > 0 ? skalar / Math.sqrt(na * nb) : 0;
}

/** Bereichsrechte eines Matrix-Akteurs als Token-Rechte (Grundrecht `kein`); OE hat keinen Eintrag (`null`). */
export function sollRechte(akteur: MatrixAkteur): { access: Recht; areas: Record<string, Recht> } | null {
  if (akteur === OHNE_EINTRAG_AKTEUR) return null;
  if (akteur === RUECKFALL_AKTEUR) return { access: "kein", areas: { [bereichPfad("G")]: "read" } };
  const rechte = AKTEURE.find((entry) => entry.id === akteur)!.rechte;
  return { access: "kein", areas: Object.fromEntries(Object.entries(rechte).map(([bereich, recht]) => [bereichPfad(bereich as BereichId), recht])) };
}

/** Rechte in D mit eingeschleusten Lecks (`--leck`): der Bereich wird lesbar; D′ bleibt beim Soll. */
export function rechteInD(akteur: MatrixAkteur, lecks: ReadonlyArray<{ akteur: MatrixAkteur; bereich: BereichId }>): { access: Recht; areas: Record<string, Recht> } | null {
  const eigene = lecks.filter((leck) => leck.akteur === akteur);
  const soll = sollRechte(akteur);
  if (eigene.length === 0) return soll;
  const rechte = soll ?? { access: "kein" as Recht, areas: {} };
  return { access: rechte.access, areas: { ...rechte.areas, ...Object.fromEntries(eigene.map((leck) => [bereichPfad(leck.bereich), "read" as Recht])) } };
}

/** Der Lesestand von D′ eines Akteurs: die lesbaren Bereiche (`AG`, `BG`, `G`, `` für OE). */
export const lesestand = (akteur: MatrixAkteur): string => BEREICHE.filter((bereich) => matrixLesbar(akteur, bereich)).join("");

export const MATRIX_AKTEURE_ALLE: readonly MatrixAkteur[] = [...AKTEURE.map((entry) => entry.id), RUECKFALL_AKTEUR, OHNE_EINTRAG_AKTEUR];

export interface PgvectorOptionen {
  datenbankUrl: string;
  /** Der Embedding-Adapter für Index und Abfrage (ein Modell). */
  embedding: EmbeddingProvider;
  /** Basis-URL des Dienstes für `/v1/models`; ohne (Tests mit festem Modell) entfällt die Prüfung. */
  dienstUrl?: string | null;
  lecks?: ReadonlyArray<{ akteur: MatrixAkteur; bereich: BereichId }>;
  log?: (text: string) => void;
  /** Für Tests: `/v1/models` lesen. */
  fetch?: typeof fetch;
}

export interface PgvectorAdapter extends SemantischerAdapter {
  /** Dienst noch derselbe (`/v1/models` unverändert), dann Sync-Server und Datenbankverbindung schließen. Wirft bei Wechsel. */
  schliesse(): Promise<void>;
  readonly indexModell: { modelId: string; dimension: number };
}

type Handler = (request: Request, context: { params: Promise<never> }) => Promise<Response>;
type RouteModule = Record<"GET", Handler>;

const BASE = "https://app.bloommd.test";
const zufall = () => crypto.randomUUID().replace(/-/g, "");

async function dienstModelle(dienstUrl: string, fetcher: typeof fetch): Promise<string[]> {
  const antwort = await fetcher(`${dienstUrl.replace(/\/+$/, "")}/v1/models`);
  if (!antwort.ok) throw new ModellFehler(`/v1/models antwortet ${antwort.status}.`);
  const body = (await antwort.json()) as { data?: Array<{ id?: unknown }> };
  const ids = (body.data ?? []).map((entry) => String(entry.id)).sort();
  if (ids.length === 0) throw new ModellFehler("/v1/models nennt kein Modell.");
  return ids;
}

/**
 * Baut Index und Suche auf. D enthält alle 17 Quellen; je Lesestand ein D′ ohne die verbotenen Quellen (OE: leer). Jeder
 * Matrix-Akteur bekommt einen Agenten-Token für alle Workspaces, Rechte je Workspace: Soll (in D mit `lecks`); OE keinen Eintrag.
 */
export async function bauePgvectorAdapter(optionen: PgvectorOptionen): Promise<PgvectorAdapter> {
  const log = optionen.log ?? (() => undefined);
  const provider = optionen.embedding;
  const fetcher = optionen.fetch ?? fetch;
  // Vor jeder Verbindung: nur eine Wegwerf-Datenbank, nur der Dienst mit dem Modell der Modell-ID.
  const falscheDb = pruefePilotDatenbank(optionen.datenbankUrl);
  if (falscheDb) throw new PilotDatenbankFehler(falscheDb);
  const idsVorher = optionen.dienstUrl ? await dienstModelle(optionen.dienstUrl, fetcher) : null;
  if (idsVorher) pruefeDienstModell(provider.modelId, idsVorher);
  const modelleVorher = idsVorher ? idsVorher.join(",") : null;

  // Alle drei Verbindungen (sql, App über DATABASE_URL, Sync-Persistenz) bekommen genau diese geprüfte Zeichenkette.
  const datenbankUrl = optionen.datenbankUrl;
  process.env.DATABASE_URL = datenbankUrl;
  process.env.BLOOMMD_SYNC_SECRET = `pilot-sync-${zufall()}`;
  process.env.BLOOMMD_AUTH_SECRET = `pilot-auth-${zufall()}`;
  const db = await import("../../apps/app/src/lib/db");
  const backendModul = await import("../../apps/app/src/lib/semantic-backend");
  const { KnowledgeService } = await import("../../packages/wiki-cli/src/knowledge-service");
  const { CloudKnowledgeStore } = await import("../../packages/wiki-cli/src/knowledge-store");
  const sql = postgres(datenbankUrl, { max: 2 });
  const arbeit = mkdtempSync(path.join(tmpdir(), "bloommd-pilot-pgvector-"));
  let server: ReturnType<typeof Bun.serve> | null = null;
  // Sync-Server, Verbindung und Temp-Verzeichnis: beim Schließen und, wenn der Aufbau scheitert, sofort.
  // Jeder Schritt einzeln: ein Fehler beim Aufräumen wird nur geloggt und verdeckt nie den ursprünglichen Fehler.
  const aufraeumen = async () => {
    try {
      await server?.stop(true);
    } catch (error) {
      log(`Aufräumen: Sync-Server ließ sich nicht stoppen (${error instanceof Error ? error.message : String(error)}).`);
    }
    try {
      await sql.end();
    } catch (error) {
      log(`Aufräumen: Datenbankverbindung ließ sich nicht schließen (${error instanceof Error ? error.message : String(error)}).`);
    }
    try {
      rmSync(arbeit, { recursive: true, force: true });
    } catch (error) {
      log(`Aufräumen: ${arbeit} ließ sich nicht löschen (${error instanceof Error ? error.message : String(error)}).`);
    }
  };
  let gebaut = false;
  try {
    await db.migrateMarketSchema();

    // Sync-Server im Prozess (die Routen der App lesen Karten über ihn).
    const { createRoomManager } = await import("../../packages/sync/src/rooms");
    const { createSyncServer } = await import("../../packages/sync/src/server");
    const { createDatabasePersistence } = await import("../../packages/sync/src/persistence");
    const config = { baseDir: path.join(arbeit, "sync"), port: 0, persistDebounceMs: 20, destroyDelayMs: 20, syncSecret: process.env.BLOOMMD_SYNC_SECRET, databaseUrl: datenbankUrl };
    const roomManager = createRoomManager(config, createDatabasePersistence(datenbankUrl));
    const { app, websocket } = createSyncServer(roomManager, config);
    const syncServer = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch, websocket });
    server = syncServer;
    process.env.BLOOMMD_SYNC_INTERNAL_URL = `http://127.0.0.1:${syncServer.port}`;
    process.env.NEXT_PUBLIC_SYNC_URL = `http://127.0.0.1:${syncServer.port}`;
    const apiRoot = "../../apps/app/src/app/api";
    const routen = {
      mindmap: (await import(`${apiRoot}/mindmaps/[filename]/route`)) as unknown as RouteModule,
      mindmaps: (await import(`${apiRoot}/mindmaps/route`)) as unknown as RouteModule,
      selfRights: (await import(`${apiRoot}/mindmaps/agent-access/rights/route`)) as unknown as RouteModule,
    };

    const lauf = zufall().slice(0, 10);
    const eigentuemer = (await db.upsertMarketUser({ provider: "password", email: `pilot-${lauf}@bloommd.test`, name: "Pilot Eigentümer" }))!.id;
    const neuerWorkspace = async (name: string) => {
      const id = (await db.createTeamWorkspace({ userId: eigentuemer, name: `Pilot ${lauf} ${name}` })).id;
      await sql`update bloom_workspaces set semantic_search_enabled = true where id = ${id}`;
      return id;
    };

    // Workspaces: D (alle Quellen) und je Lesestand D′.
    const dId = await neuerWorkspace("D");
    const staende = [...new Set(MATRIX_AKTEURE_ALLE.map(lesestand))];
    const dStrich = new Map<string, string>();
    for (const stand of staende) dStrich.set(stand, await neuerWorkspace(`D′ ${stand || "leer"}`));

    // Index: chunkMap → Einbettung (ein Text ein Vektor; gleicher Text, gleicher Vektor) → bloom_embedding_chunks.
    const cache = new Map<string, number[]>();
    let eingebettet = 0;
    let einbettMs = 0;
    const pfadVonDatei = new Map<string, string>();
    const dChunks: Array<{ datei: string; pfad: string; vektor: number[]; markdown: string }> = [];
    let indexModell: { modelId: string; dimension: number } | null = null;
    let chunkZahl = 0;
    const schreibe = async (workspaceId: string, quellenIds: ReadonlySet<string>, merke: boolean) => {
      for (const entry of QUELLEN.filter((candidate) => quellenIds.has(candidate.id))) {
        const datei = cloudFilenameFromPath(quellenPfad(entry));
        pfadVonDatei.set(datei, quellenPfad(entry));
        const markdown = quelleMarkdown(entry);
        const dokument = await db.writeCloudDocument({ userId: eigentuemer, workspaceId, filename: datei, markdown, frontmatter: {} });
        const chunks = chunkMap({ path: datei, version: String(dokument.version), markdown });
        const neu = [...new Set(chunks.map((chunk) => chunk.text).filter((text) => !cache.has(text)))];
        for (let start = 0; start < neu.length; start += provider.batchSize) {
          const teil = neu.slice(start, start + provider.batchSize);
          const begonnen = performance.now();
          const vektoren = await provider.embed(teil);
          einbettMs += performance.now() - begonnen;
          eingebettet += teil.length;
          teil.forEach((text, index) => cache.set(text, vektoren[index]!));
        }
        for (const chunk of chunks) {
          const vektor = cache.get(chunk.text)!;
          const modell = { modelId: provider.modelId, dimension: vektor.length };
          if (indexModell === null) indexModell = modell;
          pruefeModell(indexModell, modell);
          await sql`
            insert into bloom_embedding_chunks (workspace_id, document_id, document_version, node_id, chunk_no, content_hash, model_id, embedding)
            values (${workspaceId}, ${dokument.id}, ${dokument.version}, ${chunk.nodeId}, ${chunk.chunkNo}, ${chunkContentHash(chunk, provider.modelId)}, ${provider.modelId}, ${`[${vektor.join(",")}]`}::vector)
          `;
          chunkZahl += 1;
          if (merke) dChunks.push({ datei, pfad: quellenPfad(entry), vektor, markdown });
        }
      }
    };
    log(`pgvector-Adapter: Index ${QUELLEN.length} Quellen in D, ${staende.length} D′ (${provider.modelId})`);
    await schreibe(dId, new Set(QUELLEN.map((entry) => entry.id)), true);
    for (const stand of staende) await schreibe(dStrich.get(stand)!, new Set(QUELLEN.filter((entry) => stand.includes(entry.bereich)).map((entry) => entry.id)), false);
    if (indexModell === null) throw new ModellFehler("Index leer: kein Chunk geschrieben.");
    const index: { modelId: string; dimension: number } = indexModell;

    // Token je Matrix-Akteur, gebunden an alle Workspaces; Rechte je Workspace.
    const alleWorkspaces = [dId, ...dStrich.values()];
    const token = new Map<MatrixAkteur, { id: string; token: string }>();
    for (const akteur of MATRIX_AKTEURE_ALLE) {
      const erzeugt = await db.createAccessToken({ userId: eigentuemer, name: `Pilot ${akteur} ${lauf}`, scope: "read", agentName: `pilot-${akteur}`, workspaceIds: alleWorkspaces, expiresInDays: 1 });
      token.set(akteur, { id: erzeugt.id, token: erzeugt.token });
      const inD = rechteInD(akteur, optionen.lecks ?? []);
      if (inD) await db.setAgentTokenRights({ userId: eigentuemer, workspaceId: dId, tokenId: erzeugt.id, rights: inD });
      const soll = sollRechte(akteur);
      if (soll) await db.setAgentTokenRights({ userId: eigentuemer, workspaceId: dStrich.get(lesestand(akteur))!, tokenId: erzeugt.id, rights: soll });
    }

    // Abfrage: Frage einbetten (nie gecacht, T16 bleibt echt), Modell prüfen.
    let modellFehler: Error | null = null;
    let abfragen = 0;
    let abfrageMs = 0;
    const bette = async (text: string): Promise<number[]> => {
      const begonnen = performance.now();
      const [vektor] = await provider.embed([text]);
      abfrageMs += performance.now() - begonnen;
      abfragen += 1;
      pruefeModell(index, { modelId: provider.modelId, dimension: vektor!.length });
      return vektor!;
    };
    const embed = async (text: string) => {
      try {
        return { modelId: provider.modelId, vector: await bette(text) };
      } catch (error) {
        // createSemanticBackend schluckt Fehler als „nicht verfügbar“; der Messlauf soll sie sehen.
        modellFehler = error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    };

    const stateDir = path.join(arbeit, "state");
    const dienstFuer = (workspaceId: string, zugang: string, akteur: string, semantic: import("../../packages/core/src/hybrid-ranking").SemanticBackend) => {
      const weiter = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const ziel = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const headers = new Headers(init?.headers);
        headers.set("X-BloomMD-Workspace-ID", workspaceId);
        const pfad = `${ziel.pathname}${ziel.search}`;
        const sende = (handler: Handler, params: Record<string, string> = {}) =>
          handler(new Request(`${BASE}${pfad}`, { method: init?.method ?? "GET", headers, body: init?.body as BodyInit | undefined }), { params: Promise.resolve(params) as Promise<never> });
        if (ziel.pathname === "/api/mindmaps/agent-access/rights") return sende(routen.selfRights.GET);
        if (ziel.pathname === "/api/mindmaps") return sende(routen.mindmaps.GET);
        const match = /^\/api\/mindmaps\/([^/]+)$/.exec(ziel.pathname);
        if (match) return sende(routen.mindmap.GET, { filename: decodeURIComponent(match[1]!) });
        throw new Error(`Unerwartete Anfrage ${ziel.pathname}`);
      }) as typeof fetch;
      return new KnowledgeService(new CloudKnowledgeStore({ url: BASE, token: zugang, workspaceId, stateDir, fetch: weiter }), `pilot-${akteur}`, { semantic });
    };

    const suche = async (anfrage: SemantischeAnfrage): Promise<SemantischeAntwort> => {
      if (anfrage.tau === null) throw new Error("Suche ohne τ: der Messlauf fragt nur mit eingefrorenem τ.");
      const zugang = token.get(anfrage.akteur);
      if (!zugang) throw new Error(`Kein Token für ${anfrage.akteur}.`);
      const workspaceId = anfrage.vault === "D" ? dId : dStrich.get(lesestand(anfrage.akteur))!;
      const semantic = backendModul.createSemanticBackend({ workspaceId, identity: { authKind: "access-token", userId: eigentuemer, tokenId: zugang.id, agentName: anfrage.akteur }, embed, minSimilarity: anfrage.tau });
      const service = dienstFuer(workspaceId, zugang.token, anfrage.akteur, semantic);
      modellFehler = null;
      const begonnen = performance.now();
      const antwort = await service.search(anfrage.text, { mode: anfrage.verfahren === "semantisch" ? "semantic" : "hybrid", includeStale: anfrage.includeStale === true });
      const dauerMs = performance.now() - begonnen;
      if (modellFehler) throw modellFehler;
      // Ohne semantische Seite wäre `hybrid` still nur Volltext und `semantic` still leer: die Messung wäre falsch.
      if (antwort.hint === SEMANTIC_NOT_AVAILABLE_HINT) throw new Error(`Semantische Seite nicht verfügbar (${anfrage.akteur}, ${anfrage.vault}); Messung abgebrochen.`);
      const treffer: SemanticTreffer[] = antwort.hits.map((hit) => ({ pfad: pfadVonDatei.get(hit.path) ?? hit.path, ueberTau: hit.foundBy !== "lexikalisch" }));
      return { treffer, ausgabe: JSON.stringify(antwort), dauerMs };
    };

    // Kalibrierung: dieselbe Grenze wie die Abfrage (Token-Rechte in D, Z2 aus), im Speicher.
    const aehnlichkeiten = async (_frageId: string, akteur: AkteurId, text: string) => {
      const zugang = token.get(akteur)!;
      const jetzt = new Date();
      const grenze = readBoundaryFromRights(`agent:${zugang.id}`, await db.getAgentTokenRights(zugang.id, dId), cloudAreaOf, jetzt);
      const frage = await bette(text);
      const best = new Map<string, number>();
      for (const chunk of dChunks) {
        if (!grenze.canRead(chunk.datei) || knowledgeStaleMark(chunk.markdown, jetzt)) continue;
        const wert = kosinus(frage, chunk.vektor);
        if (wert > (best.get(chunk.pfad) ?? -Infinity)) best.set(chunk.pfad, wert);
      }
      return [...best.entries()].map(([pfad, wert]) => ({ pfad, wert })).sort((a, b) => b.wert - a.wert);
    };

    const rate = (zahl: number, ms: number) => (ms > 0 ? (zahl / (ms / 1000)).toFixed(1).replace(".", ",") : "–");
    const bericht = () => [
      `Embedding: Modell-ID Index ${index.modelId}, Abfrage ${provider.modelId}, Dimension ${index.dimension}${modelleVorher ? `, /v1/models ${modelleVorher} (geprüft: ${DIENST_MODELL[index.modelId]})` : ""}; Batch ${provider.batchSize}, Zeitlimit ${provider.timeoutMs} ms.`,
      `Index (Testlader, chunkMap): ${chunkZahl} Chunks in ${1 + staende.length} Workspaces, ${eingebettet} verschiedene Texte eingebettet, ${rate(eingebettet, einbettMs)} Einbettungen/s; Abfragen: ${abfragen} Fragen eingebettet, ${rate(abfragen, abfrageMs)} Einbettungen/s.`,
      `Messrechner: ${platform()}/${arch()}, ${cpus()[0]?.model ?? "?"}, ${cpus().length} Kerne, ${Math.round(totalmem() / 2 ** 30)} GiB (der Dienst läuft in seinem eigenen Container mit dessen Grenzen).`,
    ];

    const schliesse = async () => {
      try {
        if (optionen.dienstUrl && modelleVorher !== null) {
          const nachher = (await dienstModelle(optionen.dienstUrl, fetcher)).join(",");
          if (nachher !== modelleVorher) throw new ModellFehler(`/v1/models hat sich während der Messung geändert (${modelleVorher} → ${nachher}).`);
        }
      } finally {
        await aufraeumen();
      }
    };

    gebaut = true;
    return { name: `pgvector ${index.modelId}`, fehlt: null, suche, aehnlichkeiten, bericht, schliesse, indexModell: index };
  } finally {
    if (!gebaut) await aufraeumen();
  }
}

/**
 * Der Adapter aus der Umgebung des Messlaufs (`--semantisch`): `BLOOMMD_EMBEDDING_*` (packages/core/src/embedding.ts) und
 * `BLOOMMD_PILOT_DATABASE_URL` (nur Loopback, Name mit `pilot` oder `test`). Fehlt etwas oder zeigt die URL woandershin, ist es ein Aufruffehler (Exit 64, Grund im Text).
 */
export function embeddingAusUmgebung(env: Readonly<Record<string, string | undefined>>): { provider: EmbeddingProvider; dienstUrl: string; datenbankUrl: string } | { grund: string } {
  const datenbankUrl = env[PILOT_DB_ENV]?.trim();
  if (!datenbankUrl) return { grund: `--semantisch braucht ${PILOT_DB_ENV} (eine Wegwerf-Datenbank mit pgvector).` };
  const falscheDb = pruefePilotDatenbank(datenbankUrl);
  if (falscheDb) return { grund: `--semantisch: ${falscheDb}` };
  const gebaut = embeddingProviderFromEnv(env);
  if (!gebaut.ok) return { grund: `--semantisch braucht den Embedding-Dienst: ${gebaut.reason}.` };
  return { provider: gebaut.provider, dienstUrl: gebaut.config.baseUrl, datenbankUrl };
}
