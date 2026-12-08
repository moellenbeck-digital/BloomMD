/**
 * Aufzeichnung des Modellkontexts in der Testumgebung (Ticket #685, Nachweis S10 des Such- und RAG-Piloten,
 * `docs/SUCHE-UND-RAG-PILOT.md` 5 S10, 7.5, 8.1 Punkt 3).
 *
 * BloomMD ruft kein Modell auf. „Modellkontext“ ist alles, was BloomMD einem Agenten oder Modell übergibt: das Ergebnis eines
 * MCP-Werkzeugs (`agent mcp`) und die Ausgabe der Agenten-CLI (`agent search` und die übrigen Learning-Befehle). Der Messlauf
 * (`bun run pilot:messlauf`) schaltet die Aufzeichnung ein und prüft sie mit seiner Leck-Erkennung.
 *
 * Die Aufzeichnung darf selbst kein Leck sein. Deshalb gilt, nacheinander (die erste Sperre entscheidet):
 *  1. Ohne `BLOOMMD_MODELLKONTEXT_DATEI` wird nichts aufgezeichnet und nichts angelegt.
 *  2. In Produktion (`NODE_ENV=production` oder `BLOOMMD_DEPLOYMENT=production`) wird nichts aufgezeichnet, auch wenn die
 *     Variable gesetzt ist; dazu ein Hinweis auf stderr.
 *  3. Nur ein Vault unterhalb des Temp-Verzeichnisses (`os.tmpdir()`) wird aufgezeichnet, und die Datei muss ebenfalls dort liegen
 *     (absoluter Pfad, kein Symlink). Cloud-Ziele werden nie aufgezeichnet. Ein fehlendes Elternverzeichnis der Datei wird erst
 *     nach diesen Sperren angelegt, mit Modus 0700; bestehende Verzeichnisse (etwa /tmp) bleiben, wie sie sind.
 *  4. Die Datei gehört dem Besitzer (Modus 0600). Geschrieben wird über `open` mit O_NOFOLLOW (und O_NONBLOCK): wird das Ziel
 *     nach der Prüfung in einem geteilten /tmp gegen einen Symlink getauscht, scheitert das Öffnen. Am geöffneten Handle muss
 *     das Ziel eine reguläre Datei des eigenen Nutzers sein; erst nach `chmod 0600` am Handle wird die Zeile geschrieben.
 *     Die Datei enthält nie den Schlüssel, nur den Namen des Agenten und eine Schlüssel-ID (die ersten 12 Zeichen des
 *     SHA-256 des Schlüssels). Löschen ist Sache dessen, der das Temp-Verzeichnis anlegt.
 *
 * Eine Zeile je Aufruf (JSON Lines): `{at, akteur, schluesselId, kanal, werkzeug, suche?, fehler, ergebnis}`; `ergebnis` ist der
 * vollständige Text, den der Agent bekommen hat. `suche` ist nur die eigene Eingabe des Akteurs bei einer Suche.
 */
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { hashAgentKey, resolveVaultIdentity } from "./vault-agents";

export const MODELLKONTEXT_ENV = "BLOOMMD_MODELLKONTEXT_DATEI";
export type ModellkontextKanal = "mcp" | "agenten-cli";

export interface ModellkontextEintrag {
  at: string;
  akteur: string;
  schluesselId: string;
  kanal: ModellkontextKanal;
  werkzeug: string;
  suche?: string;
  fehler: boolean;
  ergebnis: string;
}

export type Schalter = { aktiv: true; datei: string } | { aktiv: false; grund: "aus" | "produktion" | "pfad" | "vault"; hinweis?: string };

/** Läuft der Prozess in Produktion? `NODE_ENV=production` oder die ausdrückliche Marke `BLOOMMD_DEPLOYMENT=production`. */
export const istProduktion = (env: NodeJS.ProcessEnv): boolean => env.NODE_ENV?.trim().toLowerCase() === "production" || env.BLOOMMD_DEPLOYMENT?.trim().toLowerCase() === "production";

const innerhalb = (kind: string, wurzel: string): boolean => {
  const relativ = path.relative(wurzel, kind);
  return relativ !== "" && !relativ.startsWith("..") && !path.isAbsolute(relativ);
};

/** Auflösung eines Pfads, der noch nicht existieren muss: das Elternverzeichnis wird aufgelöst. */
async function aufloesen(pfad: string): Promise<string> {
  try {
    return await realpath(pfad);
  } catch {
    return path.join(await realpath(path.dirname(pfad)), path.basename(pfad));
  }
}

/**
 * Auflösung eines absoluten Pfads, der (samt Elternverzeichnissen) noch nicht existieren muss: der nächste vorhandene Vorfahr
 * wird aufgelöst, die fehlenden Teile werden angehängt. Legt nichts an.
 */
async function aufloesenMitFehlenden(pfad: string): Promise<string> {
  const fehlend: string[] = [];
  let aktuell = pfad;
  for (;;) {
    try {
      return path.join(await realpath(aktuell), ...fehlend);
    } catch (error) {
      const oben = path.dirname(aktuell);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || oben === aktuell) throw error;
      fehlend.unshift(path.basename(aktuell));
      aktuell = oben;
    }
  }
}

/** Öffnen ohne Symlink am Ziel und ohne Blockieren (etwa an einer FIFO); unter Windows fehlen die Konstanten. */
const OEFFNEN = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Hängt eine Zeile an die freigegebene Datei an. Legt ein fehlendes Elternverzeichnis mit 0700 an, öffnet mit O_NOFOLLOW,
 * prüft am Handle (reguläre Datei, eigener Nutzer), setzt 0600 und schreibt dann mit einem Aufruf. Wirft bei jedem Verstoß.
 */
async function haengeAn(datei: string, zeile: string): Promise<void> {
  await mkdir(path.dirname(datei), { recursive: true, mode: 0o700 });
  const handle = await open(datei, OEFFNEN, 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Ziel ist keine reguläre Datei");
    if (typeof process.getuid === "function" && info.uid !== process.getuid()) throw new Error("Ziel gehört einem anderen Nutzer");
    await handle.chmod(0o600);
    const daten = Buffer.from(zeile, "utf8");
    const { bytesWritten } = await handle.write(daten, 0, daten.length);
    if (bytesWritten !== daten.length) throw new Error("Zeile unvollständig geschrieben");
  } finally {
    await handle.close();
  }
}

/** Entscheidet, ob für dieses Vault aufgezeichnet wird. Legt nichts an. */
export async function pruefeSchalter(env: NodeJS.ProcessEnv, vaultRoot: string, temp: string = tmpdir()): Promise<Schalter> {
  const gesetzt = env[MODELLKONTEXT_ENV]?.trim();
  if (!gesetzt) return { aktiv: false, grund: "aus" };
  if (istProduktion(env)) {
    return { aktiv: false, grund: "produktion", hinweis: `${MODELLKONTEXT_ENV} ist gesetzt, wird in Produktion (NODE_ENV=production oder BLOOMMD_DEPLOYMENT=production) aber ignoriert: keine Aufzeichnung des Modellkontexts.` };
  }
  try {
    const tempReal = await realpath(temp);
    if (!path.isAbsolute(gesetzt)) throw new Error("kein absoluter Pfad");
    const datei = await aufloesenMitFehlenden(path.resolve(gesetzt));
    if (!innerhalb(datei, tempReal)) throw new Error("Datei liegt nicht im Temp-Verzeichnis");
    const vault = await aufloesen(path.resolve(vaultRoot));
    if (!innerhalb(vault, tempReal)) return { aktiv: false, grund: "vault", hinweis: `${MODELLKONTEXT_ENV} ist gesetzt, der Vault liegt aber nicht im Temp-Verzeichnis: keine Aufzeichnung des Modellkontexts (nur Temp-Vaults von Testläufen).` };
    // Kein Symlink als Ziel: die Aufzeichnung würde sonst an eine fremde Stelle schreiben. Das ist die frühe, klare Meldung;
    // die eigentliche Sicherung gegen einen späteren Tausch ist O_NOFOLLOW beim Öffnen (haengeAn).
    const vorhanden = await lstat(path.resolve(gesetzt)).catch(() => null);
    if (vorhanden && (vorhanden.isSymbolicLink() || !vorhanden.isFile())) throw new Error("Ziel ist keine reguläre Datei");
    return { aktiv: true, datei };
  } catch (error) {
    return { aktiv: false, grund: "pfad", hinweis: `${MODELLKONTEXT_ENV} ist ungültig (${error instanceof Error ? error.message : "Fehler"}; erwartet: absoluter Pfad einer Datei im Temp-Verzeichnis): keine Aufzeichnung des Modellkontexts.` };
  }
}

const gemeldet = new Set<string>();

export interface AufzeichnungsAufruf {
  vaultRoot: string;
  /** Der Agentenschlüssel des Aufrufs (`BLOOMMD_AGENT_KEY`); nur sein Hash-Anfang wird gespeichert. */
  key?: string;
  kanal: ModellkontextKanal;
  werkzeug: string;
  suche?: string;
  fehler: boolean;
  text: string;
}

export interface AufzeichnungsOptionen {
  env?: NodeJS.ProcessEnv;
  stderr?: (text: string) => void;
  temp?: string;
  now?: () => Date;
}

/**
 * Zeichnet einen Aufruf auf, wenn der Schalter es erlaubt. Gibt zurück, ob geschrieben wurde. Wirft nie: ein Fehler der
 * Aufzeichnung darf den Aufruf des Agenten nicht verändern; er steht auf stderr.
 */
export async function zeichneAuf(aufruf: AufzeichnungsAufruf, optionen: AufzeichnungsOptionen = {}): Promise<boolean> {
  const env = optionen.env ?? process.env;
  const stderr = optionen.stderr ?? ((text: string) => void process.stderr.write(text));
  try {
    const schalter = await pruefeSchalter(env, aufruf.vaultRoot, optionen.temp);
    if (!schalter.aktiv) {
      // Ein Hinweis je Grund und Prozess genügt (der MCP-Server läuft lange).
      if (schalter.hinweis && !gemeldet.has(schalter.grund)) {
        gemeldet.add(schalter.grund);
        stderr(`${schalter.hinweis}\n`);
      }
      return false;
    }
    const key = aufruf.key?.trim();
    const identitaet = await resolveVaultIdentity(path.join(aufruf.vaultRoot, ".bloommd"), key, "Agent");
    const eintrag: ModellkontextEintrag = {
      at: (optionen.now?.() ?? new Date()).toISOString(),
      akteur: identitaet.agent,
      schluesselId: key ? hashAgentKey(key).slice(0, 12) : "-",
      kanal: aufruf.kanal,
      werkzeug: aufruf.werkzeug,
      ...(aufruf.suche !== undefined ? { suche: aufruf.suche } : {}),
      fehler: aufruf.fehler,
      ergebnis: aufruf.text,
    };
    // Ein Schreibaufruf je Zeile (O_APPEND), nur für den Besitzer lesbar, nie durch einen Symlink.
    await haengeAn(schalter.datei, `${JSON.stringify(eintrag)}\n`);
    return true;
  } catch (error) {
    stderr(`Aufzeichnung des Modellkontexts fehlgeschlagen: ${error instanceof Error ? error.message : "Fehler"}\n`);
    return false;
  }
}

/** Setzt die Hinweise zurück (nur für Tests). */
export function vergesseHinweise(): void {
  gemeldet.clear();
}
