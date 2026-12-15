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
 *     (absoluter Pfad, kein Symlink, kein Hardlink). Cloud-Ziele werden nie aufgezeichnet. Aufgelöst wird nur das
 *     Elternverzeichnis; der Dateiname bleibt, wie er gesetzt ist (ein Symlink am Ziel wird nie aufgelöst, sondern abgelehnt).
 *     Ein hängender Symlink im Pfad gilt nicht als „fehlt“, sondern sperrt. Fehlende Verzeichnisse werden erst nach diesen
 *     Sperren angelegt, einzeln, mit Modus 0700; jedes Verzeichnis unterhalb des Temp-Verzeichnisses muss danach ein echtes
 *     Verzeichnis (kein Symlink) des eigenen Nutzers sein. Das Temp-Verzeichnis selbst (etwa /tmp) bleibt, wie es ist.
 *  4. Die Datei gehört dem Besitzer (Modus 0600). Geschrieben wird über `open` mit O_NOFOLLOW (und O_NONBLOCK): wird das Ziel
 *     nach der Prüfung in einem geteilten /tmp gegen einen Symlink getauscht, scheitert das Öffnen. Am geöffneten Handle muss
 *     das Ziel eine reguläre Datei des eigenen Nutzers mit genau einem Link sein, `realpath` der Datei muss der geprüfte Pfad
 *     sein und `lstat` des Pfads dieselbe Datei (dev/ino) wie das Handle; erst nach `chmod 0600` am Handle wird die Zeile
 *     geschrieben. Die Datei enthält nie den Schlüssel, nur den Namen des Agenten und eine Schlüssel-ID (die ersten 12 Zeichen
 *     des SHA-256 des Schlüssels). Löschen ist Sache dessen, der das Temp-Verzeichnis anlegt.
 *
 * Grenze: Bei voller Platte kann ein Schreibaufruf nur einen Teil der Zeile schreiben. Das wird als Fehler gemeldet (stderr),
 * die angefangene Zeile bleibt aber in der Datei stehen; Leser der Datei müssen eine unvollständige letzte Zeile verwerfen.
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

const fehlt = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Auflösung eines absoluten Verzeichnispfads, der (samt Elternverzeichnissen) noch nicht existieren muss: der nächste
 * vorhandene Vorfahr wird aufgelöst, die fehlenden Teile werden angehängt. Ein Pfadteil, den `realpath` nicht findet, den
 * `lstat` aber sieht, ist ein hängender Symlink: dann wird abgebrochen, statt ihn als „fehlt“ zu behandeln. Legt nichts an.
 */
async function aufloesenMitFehlenden(pfad: string): Promise<string> {
  const fehlend: string[] = [];
  let aktuell = pfad;
  for (;;) {
    try {
      return path.join(await realpath(aktuell), ...fehlend);
    } catch (error) {
      const oben = path.dirname(aktuell);
      if (!fehlt(error) || oben === aktuell) throw error;
      const vorhanden = await lstat(aktuell).catch((lstatFehler: unknown) => {
        if (fehlt(lstatFehler)) return null;
        throw lstatFehler;
      });
      if (vorhanden) throw new Error("hängender Symlink im Pfad");
      fehlend.unshift(path.basename(aktuell));
      aktuell = oben;
    }
  }
}

const eigenerNutzer = (uid: number): boolean => typeof process.getuid !== "function" || uid === process.getuid();

/**
 * Legt die Verzeichnisse zwischen dem Temp-Verzeichnis und `ordner` einzeln an (0700), ohne einem Symlink zu folgen: nach
 * jedem `mkdir` muss `lstat` ein echtes Verzeichnis des eigenen Nutzers zeigen, sonst wird abgebrochen. Ein Symlink, den ein
 * anderer zwischen Prüfung und Anlegen an die Stelle eines fehlenden Verzeichnisses legt, wird so erkannt.
 */
async function legeVerzeichnisseAn(ordner: string, tempReal: string): Promise<void> {
  const relativ = path.relative(tempReal, ordner);
  if (relativ === "") return;
  if (relativ.startsWith("..") || path.isAbsolute(relativ)) throw new Error("Datei liegt nicht im Temp-Verzeichnis");
  let aktuell = tempReal;
  for (const teil of relativ.split(path.sep)) {
    aktuell = path.join(aktuell, teil);
    await mkdir(aktuell, { mode: 0o700 }).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    const info = await lstat(aktuell);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Verzeichnis im Pfad ist kein echtes Verzeichnis");
    if (!eigenerNutzer(info.uid)) throw new Error("Verzeichnis im Pfad gehört einem anderen Nutzer");
  }
}

/** Öffnen ohne Symlink am Ziel und ohne Blockieren (etwa an einer FIFO); unter Windows fehlen die Konstanten. */
const OEFFNEN = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Hängt eine Zeile an die freigegebene Datei an. Legt fehlende Verzeichnisse einzeln mit 0700 an, öffnet mit O_NOFOLLOW,
 * prüft am Handle (reguläre Datei, eigener Nutzer, ein Link, derselbe Pfad und dieselbe Datei wie geprüft), setzt 0600 und
 * schreibt dann mit einem Aufruf. Wirft bei jedem Verstoß.
 */
async function haengeAn(datei: string, zeile: string, tempReal: string): Promise<void> {
  await legeVerzeichnisseAn(path.dirname(datei), tempReal);
  const handle = await open(datei, OEFFNEN, 0o600);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Ziel ist keine reguläre Datei");
    if (!eigenerNutzer(info.uid)) throw new Error("Ziel gehört einem anderen Nutzer");
    if (info.nlink !== 1) throw new Error("Ziel hat mehrere Hardlinks");
    // Das Handle muss genau die Datei unter dem geprüften Pfad sein: kein Tausch eines Pfadteils oder der Datei seit dem Öffnen.
    if ((await realpath(datei)) !== datei) throw new Error("Ziel wurde nach der Prüfung verändert");
    const amPfad = await lstat(datei);
    if (amPfad.dev !== info.dev || amPfad.ino !== info.ino) throw new Error("Ziel wurde nach der Prüfung verändert");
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
    const absolut = path.resolve(gesetzt);
    const name = path.basename(absolut);
    if (!name || name === "." || name === ".." || absolut === path.dirname(absolut)) throw new Error("kein Dateiname");
    // Nur das Elternverzeichnis auflösen, den Dateinamen unverändert anhängen: ein Symlink am Ziel darf nie aufgelöst werden,
    // sonst zeigt `datei` nach einem Tausch zurück auf eine reguläre Datei auf das Ziel des Symlinks.
    const datei = path.join(await aufloesenMitFehlenden(path.dirname(absolut)), name);
    if (!innerhalb(datei, tempReal)) throw new Error("Datei liegt nicht im Temp-Verzeichnis");
    const vault = await aufloesen(path.resolve(vaultRoot));
    if (!innerhalb(vault, tempReal)) return { aktiv: false, grund: "vault", hinweis: `${MODELLKONTEXT_ENV} ist gesetzt, der Vault liegt aber nicht im Temp-Verzeichnis: keine Aufzeichnung des Modellkontexts (nur Temp-Vaults von Testläufen).` };
    // Kein Symlink als Ziel: die Aufzeichnung würde sonst an eine fremde Stelle schreiben. Das ist die frühe, klare Meldung;
    // die eigentliche Sicherung gegen einen späteren Tausch ist O_NOFOLLOW beim Öffnen (haengeAn).
    const vorhanden = await lstat(datei).catch((error: unknown) => {
      if (fehlt(error)) return null;
      throw error;
    });
    if (vorhanden && (vorhanden.isSymbolicLink() || !vorhanden.isFile())) throw new Error("Ziel ist keine reguläre Datei");
    if (vorhanden && vorhanden.nlink !== 1) throw new Error("Ziel hat mehrere Hardlinks");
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
    await haengeAn(schalter.datei, `${JSON.stringify(eintrag)}\n`, await realpath(optionen.temp ?? tmpdir()));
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
