/**
 * `bloommd-wiki agent …`: run the knowledge MCP server for an agent and let the owner set its
 * rights, review proposals, read the change log and undo changes.
 */
import { stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isKnowledgeInputError, KNOWLEDGE_TASK_STATUSES } from "@bloommd/core/knowledge";
import { isTeamName } from "@bloommd/core/knowledge-templates";
import { areaCovers, isUnfinishedArea, normalizeAreaPath, strictAccessConfig, type VaultAccess, type VaultAccessConfig } from "@bloommd/core/agent-ledger";
import { noAccessNote } from "./access-hint";
import { CloudAgentError, type CloudAgentToken } from "./cloud-agent";
import { createCloudSemanticBackend } from "./cloud-semantic";
import { isLearningCommand, LEARNING_USAGE, LearningCliError, missingFolderLines, runLearningCommand, type LearningDeps } from "./agent-learnings";
import { announceLegacyCloudState, describeRights, readLegacyCloudState, readMigrationMarker, takeOverRights, writeMigrationMarker } from "./cloud-migration";
import { knowledgeServerOptions, type KnowledgeTargets } from "./knowledge-mcp";
import { zeichneAuf } from "./modellkontext";
import { KnowledgeInputError } from "@bloommd/core/knowledge";
import { GATE_NOTHING_NEW_MAX } from "@bloommd/core/agent-gate-finish";
import { GateAccessDeniedError, GATE_LIMIT_DEFAULT, GATE_LIMIT_MAX, GATE_TEXT_MAX, parseGateFinishInput, parseGateStartInput } from "./agent-gate";
import { KnowledgeService } from "./knowledge-service";
import { CloudKnowledgeStore, nodeStateFiles, VaultKnowledgeStore, writeAccessConfig, type AgentAccessConfig } from "./knowledge-store";
import { accessScope, AccessAudit, AGENT_KEY_ENV, GuardedVaultStore, readAgentsFile, readLegacyRights, resolveVaultIdentity, setAgentRights, setWithoutKey, VaultAgentsError, isBoundToPerson, ON_BEHALF_ENV, ownerViewRefusal, setOnlyOnBehalf } from "./vault-agents";
import { releaseAsPerson } from "./release-as-person";
import { runMcpServer } from "./mcp";
import { compareStands, createStand, exportStand, importStand, listStands, resetToStand, showStand, STAND_COMMANDS, StandError, standContent, type StandContext } from "./agent-stand";
import { exportLesestand, LesestandError } from "./agent-lesestand";

export const AGENT_USAGE = `Agent-Befehle (Wissen in BloomMD-Maps ablegen):
  agent mcp --vault <ordner> [--cloud <url> --workspace <id>] [--name <agent>] [--schleife-max <n>]
        MCP-Server für OpenClaw/Claude. Cloud-Token aus BLOOMMD_TOKEN. Im Vault erkennt der Server den
        Agenten an seinem Schlüssel aus BLOOMMD_AGENT_KEY (nie als Argument), nicht an --name.
        Die lesenden und suchenden Werkzeuge haben einen optionalen Parameter \`loop\` (Schleifen-ID): Aufrufe mit
        derselben ID sind die Schritte einer Agent-Schleife (höchstens n Schritte, Standard 5; Widerruf, Ablauf
        und Identitätswechsel beenden sie endgültig, siehe docs/SUCHE-UND-RAG-PILOT.md).
  agent gate start <ziel> --task <id> --area <bereich> [--limit <n>]
        Preflight vor der Arbeit an einer Aufgabe (MCP: bloommd_gate_start). Prüft das Recht des Agenten im
        Bereich (längster passender Bereich), liefert als JSON das freigegebene (freigabe: freigegeben; eine Map ohne freigabe nur mit status bestätigt
        und gültigem verified), nicht abgelaufene Wissen des Bereichs und seiner Unterbereiche (höchstens n Maps, Standard ${GATE_LIMIT_DEFAULT}, 1–${GATE_LIMIT_MAX}; je Map Pfad, Titel, Version,
        review_by; neueste Bestätigung zuerst) und schreibt einen Startvermerk (Agent, Aufgabe, Bereich, Zeit,
        gelesene Maps) ins Protokoll (agent log; mit --cloud auch im Browser unter „Agenten verwalten“).
        <ziel> ist der Vault-Ordner (Agent über BLOOMMD_AGENT_KEY) oder --cloud <url> [--workspace <id>]
        (Agent-Token aus BLOOMMD_TOKEN). --task und --area sind Pflicht, einzeilig, höchstens ${GATE_TEXT_MAX} Zeichen.
        Ohne Recht im Bereich (kein): „kein Zugriff“, Exitcode 1, kein Wissen, kein Startvermerk; die
        Ablehnung steht im Protokoll. Ohne Treffer: "maps": [], Exitcode 0, der Startvermerk entsteht trotzdem.
  agent gate finish <ziel> --task <id> [--nichts-neues "<grund>"]
        Gegenstück zu gate start, nach der Arbeit an der Aufgabe (MCP: bloommd_gate_finish). Findet den
        Startvermerk desselben Agenten zur selben --task und prüft die Maps, die der Agent seitdem geschrieben
        oder vorgeschlagen hat (laut Protokoll): mindestens eine davon muss eine Wissens-Map sein, oder
        --nichts-neues nennt einen Grund (eine Zeile, höchstens ${GATE_NOTHING_NEW_MAX} Zeichen); jede geänderte
        Wissens-Map braucht owner, review_by (oder stale_after) und source (bei Vorschlägen gilt der
        vorgeschlagene Stand); das Recht im Bereich jeder geänderten Map muss jetzt mindestens propose sein.
        Ausgabe: JSON mit ok, maps (geprüft), zur_freigabe (die Wissens-Maps, die der Abschluss auf freigabe:
        zur-freigabe gesetzt hat) und findings (Befunde code kein_startvermerk, kein_wissen,
        kein_recht, pflichtfeld mit path und field). Exitcode 0 = grün, 1 = rot (Befunde). Bei jedem Aufruf
        entsteht ein Abschlussvermerk im Protokoll (agent log; mit --cloud auch unter „Agenten verwalten“).
        Ziel wie bei gate start. --nichts-neues "" oder zu lang gilt als fehlender Grund (kein_wissen).
  agent freigabe liste <ziel> [--area <bereich>]
        Maps, die auf ihre Freigabe warten (freigabe: zur-freigabe; MCP: bloommd_release_list), im Bereich und seinen
        Unterbereichen, nach Pfad: je Map Pfad, Titel, Bereich, Version, autor und darfFreigeben (darf dieser Agent sie
        freigeben oder ablehnen; sonst grund). Ohne --area alles, was der Agent sehen darf.
  agent freigabe beantragen <ziel> <pfad>      Freigabe beantragen: freigabe: zur-freigabe (MCP: bloommd_release_request).
  agent freigabe freigeben <ziel> <pfad>       Map freigeben (MCP: bloommd_release_grant): freigabe: freigegeben mit freigegeben_von
        und freigegeben_am. Nur Prüfer: der Agent steht unter reviewers im Kopf der index.md des Bereichs (die nächste Liste nach
        oben gilt auch für Unterbereiche) und hat dort das Recht write. Nie der Autor der Map (autor), und ohne Liste gar kein Agent.
  agent freigabe ablehnen <ziel> <pfad>        Map ablehnen (MCP: bloommd_release_decline): freigabe: abgelehnt, gleiche Regeln.
        <ziel> wie bei gate start. Optional --grund "<text>" (Protokoll) und --version <v> (Map-Version aus bloommd_get_map).
        Ausgabe: JSON. Eine Ablehnung des Befehls hat ok: false und einen maschinenlesbaren code (selbstfreigabe, kein_pruefer,
        nur_menschen, kein_recht, keine_wissens_map), Exitcode 1; die Map bleibt unverändert. Ändert sich der Text einer freigegebenen
        Map, steht sie wieder auf zur-freigabe (eine Änderung nur im Frontmatter ändert nichts). gate start liefert nur freigegebene Maps.
  agent freigabe freigeben|ablehnen <vault> <pfad> --als <kennung> --anzeige <name> --version <v>
        Für ein Programm, das den Vault einbettet: es entscheidet für eine Person, die es selbst angemeldet hat (BloomMD glaubt
        ihm das). Nur der Owner (mit BLOOMMD_AGENT_KEY: code nur_owner, nichts geschrieben), nur Vault, kein MCP-Werkzeug.
        <kennung> muss unter reviewers stehen; ohne Liste wird abgelehnt. Kennung und Name dürfen kein Agentenname sein.
        freigegeben_von wird <name>. <v> ist die Version, die die Person gesehen hat. Wer selbst Geschriebenes (autor) freigibt,
        erhält selbstfreigabe: true, ohne erkennbare Person als autor "unbekannt". Weitere code: kennung_ungueltig,
        anzeige_ungueltig, agentenname, agenten_unlesbar, pruefliste_fehlt, pruefliste_ungueltig, kein_pruefer,
        version_veraltet, keine_wissens_map, karte_nicht_gefunden, karte_nicht_beschreibbar, grund_ungueltig,
        protokoll_fehlgeschlagen. Ein Feld warnung bei ok: true heißt: entschieden, aber Verlauf oder Protokoll unvollständig.
        Optional --grund (eine Zeile, höchstens 500 Zeichen).
  agent stand anlegen <name> <karte…> [--vault <ordner> | --cloud <url> [--workspace <id>]]
        Freigegebener Stand (Ersatz für Lock-Dateien): schreibt die Karten unter dem Namen fest, je Karte Pfad, Hash
        (contentRevision) und der Inhalt als Kopie (Manifest plus Markdown im Bereich Staende/<name>/, OKF v0.2).
        Nur der Owner (Vault ohne BLOOMMD_AGENT_KEY, Cloud-Token ohne Beschränkung): mit Agentenschlüssel
        ok: false, code nur_owner, Exitcode 1, nichts geschrieben. Ein vorhandener Name wird nie überschrieben.
  agent stand liste                       (lesend, gleiche Ziel-Schalter)
  agent stand zeigen <name> [--inhalt]      (lesend, gleiche Ziel-Schalter)
  agent stand vergleich <a> <b>             (lesend, gleiche Ziel-Schalter)
  agent stand export <name> <ordner>        (lesend, gleiche Ziel-Schalter)
        Ein Agent sieht nur Karten, die seine Leserechte erlauben (Pfad wie beim Festschreiben); wie viele
        ausgeblendet sind, steht in "ausgeblendet", nie ihr Pfad. vergleich: je Karte neu, entfernt, geaendert (alt, neu) oder gleich.
        export schreibt ein OKF-v0.2-Bundle (index.md, log.md, stand.json als Manifest, karten/; bloommd-wiki lint findet nichts) in einen leeren oder neuen Ordner.
  agent stand zuruecksetzen <name>          (nur Owner, wie anlegen)
  agent stand import <ordner>               (nur Owner, wie anlegen)
        zuruecksetzen schreibt die Karten des Stands als aktuellen Inhalt zurück (Historie: agent undo <changeId>);
        fehlende Karten werden wieder angelegt, gleiche bleiben unberührt. import liest einen exportierten Ordner als Stand ein
        (gleicher Name, gleiche Hashes; die Kopien müssen zum Hash im Manifest passen).
        Ausgabe immer JSON; ein Fehler hat ok: false, code (ungueltiger_name, stand_unbekannt, stand_existiert, karte_fehlt,
        stand_beschaedigt, nur_owner, ordner_nicht_leer, bundle_ungueltig, hash_stimmt_nicht) und Exitcode 1.
  agent lesestand <vault> <ordner> [--fuer <agent>]   (lesend)
        Schreibt alle für eine Identität lesbaren, freigegebenen und gültigen Karten unter ihrem Pfad in einen leeren
        oder neuen Ordner außerhalb des Vaults, dazu die Liste lesestand.json. Mit BLOOMMD_AGENT_KEY gilt dessen Agent
        (--fuer ist dann ein Fehler), ohne Schlüssel ist --fuer Pflicht; ein unbekannter Name liest nichts.
        Verweise in nicht lesbare Bereiche werden in den üblichen Schreibweisen ersetzt; ein bloßer Name im Fließtext und
        ungewöhnliche Kodierungen bleiben stehen. Ausgelassene Karten nur als Anzahl je Grund.
        Ausgabe immer JSON; ein Fehler hat ok: false, code (schluessel_ungueltig, fuer_mit_schluessel, fuer_fehlt,
        rechte_unlesbar, rechte_geaendert, vault_fehlt, ordner_ungueltig, ordner_nicht_leer, pfad_kollision,
        karte_nicht_lesbar, karte_nicht_ersetzbar, name_reserviert, vault_zu_gross, vault_nicht_lesbar,
        ordner_nicht_verfuegbar, protokoll_fehlgeschlagen, schreiben_fehlgeschlagen) und Exitcode 1; dann entsteht kein Ordner.
  agent context --stand <name> [--vault <ordner> | --cloud <url> [--workspace <id>]]
        Liefert genau die festgeschriebenen Inhalte des Stands (pfad, hash, inhalt), auch wenn die Karten seither
        geändert wurden.
  agent context [--bereich <Team/x>] [--max-zeichen <n>] [--vault <ordner> | --cloud <url> [--workspace <id>]]
        Start-Wissen des Agenten in einem Aufruf (#1300, MCP: bloommd_agent_context): die Startseite <bereich>/Übersicht (Vorgabe: der
        Team-Bereich des Agenten) und die Karten, auf die sie direkt verlinkt (eine Ebene). Als Anweisung zählt nur, was freigegeben ist:
        status stable, Vertrauensstufe verified (kein verified, das der Agent selbst gesetzt hat), Freigabe freigegeben (#636), nicht
        abgelaufen. Je Karte pfad, titel, typ (type im Kopf, z. B. skill), version, hash, gliederung; die Startseite zuerst. Alles andere
        steht nur unter hinweise (pfad, grund), ohne Inhalt. --max-zeichen (Vorgabe 20000): was nicht ganz hineinpasst, steht unter
        abgeschnitten, nie halb. Links in Bereiche ohne Leserecht zählen nur als ausgeblendet. Fehler mit ok: false und code
        (startseite_fehlt, startseite_nicht_freigegeben, bereich_fehlt, limit_zu_klein, ungueltige_eingabe), Exitcode 1.
  agent setup <ziel> [--access <kein|read|propose|write>] [--area <Bereich>=<recht> …] [--agent <name|id>]
        Rechte des Agenten festlegen. Bereiche dürfen Unterbereiche sein (--area Learnings/dev-team=write);
        der längste passende Bereich gilt, ein Bereich ohne eigene Regel bekommt --access, ohne --access kein
        (ohne eigenes Recht gilt immer kein: kein Lesen, Auflisten, Suchen, Vorschlagen oder Schreiben).
        Vault: --agent <name> legt für den Agenten einen eigenen Schlüssel an (einmal ausgegeben, gespeichert
        wird nur der Hash; --neuer-schluessel stellt einen neuen aus) und setzt nur dessen Rechte. kein =
        weder Lesen noch Auflisten noch Suchtreffer noch Titel aus dem Bereich (Vault und --cloud).
        Ohne --agent gelten die Rechte für Aufrufe ohne Schlüssel (Altrechte der agent.json; --access kein
        sperrt sie). Cloud: ein Token ohne gesetzte Rechte hat kein; ein früher als propose geltendes Token
        ohne Eintrag bekommt propose nur mit ausdrücklichem „agent setup --cloud … --agent <name> --access propose“.
  agent rights <ziel> [--agent <name|id>]   Aktuelle Rechte anzeigen (Vault: eines Agenten oder aller)
  agent nur-im-auftrag <vault> --agent <name> an|aus
        Nur Owner, nur Vault: der Schlüssel dieses Agenten gilt nur noch in einem Prozess, der an eine Person
        gebunden ist. Ohne Bindung liest und schreibt er nichts.
        Bindung: wer den Prozess startet, setzt BLOOMMD_IM_AUFTRAG=<name aus agents.json> (gilt für agent mcp,
        wiki mcp und die CLI-Lesebefehle, nie als Werkzeug-Argument). Gebunden wird nur gelesen, und nur was
        Schlüssel und Person beide lesen dürfen; ein unbekannter oder leerer Name liest nichts. Befehle des
        Owners und --cloud stehen gebunden nicht zur Verfügung. Die Bindung beschränkt nicht, wer die
        Vault-Dateien lesen oder die Umgebung des Prozesses setzen darf.
  agent proposals <ziel>                    Offene Vorschläge des Agenten
  agent approve <ziel> <id> [--reviewer <name>] [--overwrite]
  agent reject <ziel> <id> [--reviewer <name>] [--reason <text>]
  agent due <ziel> [--days <n>]             Fällige und überfällige Aufgaben (für Routinen;
                                            blockierte sind markiert; ohne Treffer: NO_REPLY)
  agent tasks [<ordner>] [--owner <name>] [--faellig-bis <YYYY-MM-DD>] [--auch-ohne-frist]
              [--status <liste>] [--vault <ordner>]
                                            Offene Aufgaben über alle Maps als JSON ({ "tasks": [...] }),
                                            nach Fälligkeit sortiert (ohne Datum zuletzt), mit overdue.
                                            --owner trifft ganze Namen ohne Beachtung der Groß-/
                                            Kleinschreibung, auch einen von mehreren ("Ida + Tom",
                                            getrennt durch +, Komma oder &) oder den Gesamtwert,
                                            --faellig-bis nimmt auch Überfällige mit, die ohne Datum
                                            nur mit --auch-ohne-frist (offene, am Ende); ohne den
                                            Schalter nennt undatedHidden ihre Zahl.
                                            --status open,in_progress,blocked,done zeigt nur diese
                                            (ohne den Schalter: alle nicht erledigten, auch blockierte).
                                            Ohne Treffer: "tasks": [], Exitcode 0
  agent changed <ordner> --since <iso> [--area <bereich>] [--limit <n>] [--cursor <c>]
  agent changed --vault <ordner> --since <iso> …
                                            Seit <iso> geänderte Maps, egal von wem (nur Vault; JSON): Pfad, Titel,
                                            Zeit, Version und Herkunft (agent, external, mixed, unknown).
                                            Mit --vault begrenzt der Schlüssel in BLOOMMD_AGENT_KEY das Ergebnis.
  agent stale <ziel> [--days <n>] [--ohne-owner]
                                            Maps mit überschrittenem review_by (sonst stale_after), mit --days
                                            auch die der nächsten n Tage; --ohne-owner nennt zusätzlich die
                                            Wissens-Maps ohne owner (ohne Treffer: NO_REPLY)
  agent log <ziel> [--limit <n>] [--agent <name|id>]
                                            Änderungsprotokoll; im Vault zusätzlich das Zugriffsprotokoll
                                            (erlaubt und abgelehnt: Zeit, Agent, Bereich, Aktion, Entscheidung,
                                            ohne Karteninhalt)
  agent undo <ziel> <change-id>             Änderung zurücknehmen (auch freigegebene)
  agent update-node <ziel> <map-pfad> <knoten-id> --patch <json|-> [--version <v>] [--reason <text>] [--source <text>]
        Einen Knoten teilweise ändern: --patch ist ein JSON-Objekt mit title, content (+ contentMode),
        kind, status (open, in_progress, blocked, done), blockedBy (nur bei blocked), decision, due, assignee (oder owner als Alias), note, citation, url, relations und/oder children (neue
        Knoten, ans Ende des Knotens); nicht genannte Felder bleiben. "-" liest das JSON von stdin.
        Gleiche Rechte und gleiches Protokoll wie bloommd_update_node: Vorschlag oder direkt.
  agent team init <ziel> <team> [--owner <name>] [--reviewer <id>]...
                                            Team-Bereich Team/<team>/ anlegen: Übersicht (type team-bereich, owner,
                                            Fristen) und die Vorlagen Entscheidung, Runbook, Learning, Protokoll
                                            unter Team/<team>/Vorlagen/, dazu Team/<team>/index.md mit der
                                            Prüferliste reviewers (leer: reviewers: []; --reviewer <id>, mehrfach
                                            angebbar, trägt die Agenten ein, die dort freigeben dürfen, siehe
                                            agent freigabe). <team> nur a-z, 0-9 und - (sonst Exitcode 2,
                                            nichts angelegt); ohne --owner ist der Owner der Teamname. Vorhandene Maps
                                            werden nie überschrieben: Ausgabe nennt angelegt, vorgeschlagen und
                                            uebersprungen (Exitcode 0). Rechte wie bei bloommd_create_map (propose:
                                            Vorschläge). Maps aus den Vorlagen im Bereich (bloommd_create_map mit
                                            template) erben owner und review_by (Entscheidung 365, Runbook 180,
                                            Learning 90, Protokoll 365 Tage; je Bereich überschreibbar mit
                                            review_by_tage im Frontmatter der Übersicht)
  agent migrate <ziel> --agent <name|id> [--apply | --discard]
                                            Alte lokale Cloud-Rechte (agent.json) auf den Server
                                            übernehmen (höchstens diese Rechte) oder verwerfen

  <ziel> ist ein Vault-Ordner oder --cloud <url> [--workspace <id>] wie bei agent mcp.
  Bei --cloud liegen Rechte, Vorschläge und Protokoll je Agent-Token auf dem Server und werden dort
  erzwungen (auch im Browser unter „Agenten verwalten“ zu sehen und zu setzen). Alle Befehle mit
  --cloud brauchen BLOOMMD_TOKEN: der Besitzer-Token für setup, rights, proposals, approve, reject,
  log, undo und migrate; --agent wählt den Agent-Token (bei nur einem Agent-Token entfällt es).
  approve/reject nennen im Protokoll den Namen des angemeldeten Token-Besitzers; --reviewer gilt nur
  für Vault-Ordner. Ein Vorschlag, dessen Map sich inzwischen geändert hat, wird nur mit --overwrite
  übernommen.
  update-node mit --cloud ruft PATCH /api/mindmaps/<map>/nodes/<id> auf: mit einem Agent-Token gelten
  dessen Rechte (Vorschlag oder direkt, im Protokoll mit Agent und Quelle), mit dem Besitzer-Token
  schreibt es wie der Besitzer.

${LEARNING_USAGE}`;

export class AgentUsageError extends Error {}

/** Shown by `agent rights --cloud` for a token without a rights row (E4 = V2, #705): it has no access until the owner sets one. */
export const NO_ENTRY_RIGHT = "kein (kein Eintrag)";

export { CloudAgentError };

const ACCESS = new Set(["read", "propose", "write"]);
const VAULT_ACCESS_WORDS = new Set(["kein", "read", "propose", "write"]);

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

/** The value of a flag that must carry one: a missing value (end of line or the next flag) is a usage error. */
function flagValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--") || !value.trim()) throw new AgentUsageError(`${name} braucht einen Wert.`);
  return value;
}

/** Every value of a flag that may be given several times; a missing value is a usage error. */
function flagValues(args: string[], name: string): string[] {
  const values: string[] = [];
  args.forEach((value, index) => {
    if (value !== name) return;
    const next = args[index + 1];
    if (next === undefined || next.startsWith("--") || !next.trim()) throw new AgentUsageError(`${name} braucht einen Wert.`);
    values.push(next);
  });
  return values;
}

/** A real calendar day written as YYYY-MM-DD. */
function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const CHANGED_FLAGS = new Set(["--vault", "--since", "--area", "--limit", "--cursor"]);
const TASKS_FLAGS = new Set(["--vault", "--cloud", "--workspace", "--owner", "--faellig-bis", "--auch-ohne-frist", "--status"]);

function flags(args: string[], name: string): string[] {
  return args.flatMap((value, index) => (args[index - 1] === name ? [value] : []));
}

function positional(args: string[]): string[] {
  const valued = new Set(["--vault", "--cloud", "--workspace", "--name", "--schleife-max", "--access", "--area", "--reviewer", "--limit", "--days", "--reason", "--agent", "--patch", "--source", "--version", "--owner", "--faellig-bis", "--status", "--since", "--cursor"]);
  return args.filter((value, index) => !value.startsWith("--") && !valued.has(args[index - 1] ?? ""));
}

function vaultService(dir: string | undefined, name = "Owner (CLI)"): KnowledgeService {
  if (!dir) throw new AgentUsageError("Ordner fehlt (oder --cloud <url>).");
  return new KnowledgeService(new VaultKnowledgeStore(resolve(dir)), name);
}

/**
 * A vault as an agent sees it: identified by the key in `BLOOMMD_AGENT_KEY` (not by `name`, which is
 * only the label of a call without key), limited to the rights of that agent, every decision logged.
 * An unknown key gets `kein`, a call without key the old rights of `agent.json` (none without that file).
 */
export async function agentVaultService(dir: string | undefined, label = "Agent", key = process.env[AGENT_KEY_ENV]): Promise<KnowledgeService> {
  if (!dir) throw new AgentUsageError("Ordner fehlt (oder --cloud <url>).");
  const inner = new VaultKnowledgeStore(resolve(dir));
  const identity = () => resolveVaultIdentity(inner.stateDir, key, label);
  const first = await identity();
  if (key?.trim() && first.kind !== "agent") process.stderr.write(`${AGENT_KEY_ENV} gehört zu keinem Agenten dieses Vaults (oder ${join(".bloommd", "agents.json")} ist unlesbar): Zugriff „kein“.\n`);
  const guard = new GuardedVaultStore(inner, identity, new AccessAudit(nodeStateFiles(inner.stateDir)));
  return new KnowledgeService(guard, first.agent, { identity, audit: (area, action, decision) => guard.record(area, action, decision) });
}

/** Where the requests of a cloud workspace (and the old local rights, see `cloud-migration.ts`) live on this machine. */
export function cloudStateDir(url: string, workspace: string | undefined): string {
  let host: string;
  try {
    host = new URL(url).host.replace(/[^a-z0-9.-]/gi, "_");
  } catch {
    throw new AgentUsageError(`--cloud erwartet eine URL, nicht "${url}".`);
  }
  return join(process.env.HOME?.trim() || homedir(), ".bloommd", "agent-cloud", `${host}-${workspace ?? "personal"}`);
}

export function cloudService(url: string, workspace: string | undefined, token: string, name: string): KnowledgeService {
  // The semantic side (#805) is the server's: `agent search --mode semantic|hybrid` and `bloommd_search` ask it through the token, so the rights stay there.
  const semantic = createCloudSemanticBackend({ url, token, workspaceId: workspace });
  return new KnowledgeService(new CloudKnowledgeStore({ url, token, workspaceId: workspace, stateDir: cloudStateDir(url, workspace) }), name, { semantic });
}

/** The `--cloud … --workspace …` part of a command, for hints. */
function cloudTarget(rest: string[]): string {
  return `--cloud ${flag(rest, "--cloud")}${flag(rest, "--workspace") ? ` --workspace ${flag(rest, "--workspace")}` : ""}`;
}

/** The first start with a cloud target announces old local rights once; stdout stays free for results and MCP. */
async function announceLegacy(rest: string[], service: KnowledgeService): Promise<void> {
  await announceLegacyCloudState(service.store.stateDir, cloudTarget(rest), (text) => process.stderr.write(text));
}

/**
 * The owner's view of a target: `--cloud <url> [--workspace <id>]` or a vault folder as the first
 * positional argument. Returns the service and the remaining positional arguments.
 */
async function ownerTarget(rest: string[], params: string[]): Promise<{ service: KnowledgeService; args: string[] }> {
  await requireOwnerView(params[0]);
  const cloud = flag(rest, "--cloud");
  if (cloud) {
    // Rights, proposals and the log are on the server; every command needs the owner's token.
    const service = cloudService(cloud, flag(rest, "--workspace"), process.env.BLOOMMD_TOKEN?.trim() ?? "", "Owner (CLI)");
    await announceLegacy(rest, service);
    return { service, args: params };
  }
  return { service: vaultService(params[0]), args: params.slice(1) };
}

/** The owner's view of a vault is not for a bound process, nor for a key marked `nurImAuftrag`. */
async function requireOwnerView(dir: string | undefined): Promise<void> {
  const refusal = await ownerViewRefusal(dir === undefined ? undefined : resolve(dir));
  if (refusal) throw new AgentUsageError(refusal);
}

/** `agent nur-im-auftrag <vault> --agent <name> an|aus`: only the owner, so never with an agent key or in a bound process. */
async function runOnlyOnBehalf(rest: string[], params: string[]): Promise<number> {
  if (process.env[AGENT_KEY_ENV] !== undefined || isBoundToPerson()) throw new AgentUsageError(`Nur der Owner setzt nurImAuftrag: ${AGENT_KEY_ENV} und ${ON_BEHALF_ENV} dürfen nicht gesetzt sein. Nichts wurde geändert.`);
  const name = flagValue(rest, "--agent");
  const [vault, value, ...more] = params;
  if (!vault || !name || (value !== "an" && value !== "aus") || more.length > 0) throw new AgentUsageError("Aufruf: agent nur-im-auftrag <vault> --agent <name> an|aus");
  try {
    const record = await setOnlyOnBehalf(join(resolve(vault), ".bloommd"), name, value === "an");
    console.log(JSON.stringify({ ok: true, agent: record.name, nurImAuftrag: record.nurImAuftrag === true }, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof VaultAgentsError) throw new AgentUsageError(error.message);
    throw error;
  }
}

/** The agent token an owner command is about: `--agent <name|id>`, or the only one in the workspace. */
async function agentToken(service: KnowledgeService, selector: string | undefined): Promise<CloudAgentToken> {
  const tokens = await service.cloudAgent().tokens();
  const listed = tokens.map((token) => `${token.agentName} (${token.tokenName}, ${token.tokenId})`).join("; ");
  if (tokens.length === 0) throw new AgentUsageError("In diesem Workspace gibt es keinen Agent-Token. Lege unter Konto → Zugriffstokens einen Token mit Agent-Namen an.");
  if (!selector) {
    if (tokens.length === 1) return tokens[0]!;
    throw new AgentUsageError(`--agent <name|id> fehlt. Agent-Tokens: ${listed}`);
  }
  const wanted = selector.trim().toLowerCase();
  const matches = tokens.filter((token) => token.tokenId === selector || token.agentName.toLowerCase() === wanted || token.tokenName.toLowerCase() === wanted);
  if (matches.length === 1) return matches[0]!;
  throw new AgentUsageError(matches.length === 0 ? `Kein Agent-Token „${selector}“. Agent-Tokens: ${listed}` : `„${selector}“ ist nicht eindeutig; nimm die ID. Agent-Tokens: ${listed}`);
}

export function parseAccessConfig(args: string[]): AgentAccessConfig;
/** With `allowKein` (a vault with rights per agent) `kein` is a right too, as default and per area. */
export function parseAccessConfig(args: string[], allowKein: true): VaultAccessConfig;
export function parseAccessConfig(args: string[], allowKein = false): AgentAccessConfig | VaultAccessConfig {
  const allowed = allowKein ? VAULT_ACCESS_WORDS : ACCESS;
  const words = allowKein ? "kein, read, propose oder write" : "read, propose oder write";
  // E4 = V2 (#705): without --access an area without its own rule gets `kein`. Only with `allowKein` (setup).
  const given = args.includes("--access") ? flag(args, "--access") : undefined;
  const access = !args.includes("--access") && allowKein ? "kein" : given;
  if (!access || !allowed.has(access)) throw new AgentUsageError(`--access braucht ${words}.`);
  const areas: Record<string, VaultAccess> = {};
  for (const entry of flags(args, "--area")) {
    const [area, value] = entry.split("=");
    if (!area?.trim() || !value || !allowed.has(value)) throw new AgentUsageError(`--area erwartet <Bereich>=<${words.replace(/ oder /g, "|").replace(/, /g, "|")}>, nicht "${entry}".`);
    if (value !== "kein" && isUnfinishedArea(area)) throw new AgentUsageError(`--area „${area.trim()}“ ist unvollständig (neben „›“ fehlt ein Teil). Nichts wurde gespeichert; schreibe den ganzen Namen.`);
    areas[area.trim()] = value as VaultAccess;
  }
  return { access: access as VaultAccess, areas } as AgentAccessConfig | VaultAccessConfig;
}

/** Where the learning commands (`search`, `read`, `create`, `append`, `stale --json`) get their service and stdin. */
export const learningDeps: LearningDeps = {
  async open({ vault, cloud, workspace, name }) {
    if (vault) return agentVaultService(vault, name);
    const token = process.env.BLOOMMD_TOKEN?.trim();
    if (!token) throw new LearningCliError(2, "--cloud braucht ein Zugriffstoken in BLOOMMD_TOKEN (nie als Argument).");
    const service = cloudService(cloud!, workspace, token, name);
    await announceLegacy(["--cloud", cloud!, ...(workspace ? ["--workspace", workspace] : [])], service);
    return service;
  },
  stdin: () => readFileSync(0, "utf8"),
  // Model context of the test environment (#685): off unless BLOOMMD_MODELLKONTEXT_DATEI is set, never in production.
  async record(target, call) {
    if (target.vault) await zeichneAuf({ vaultRoot: resolve(target.vault), key: process.env[AGENT_KEY_ENV], kanal: "agenten-cli", werkzeug: call.command, suche: call.query, fehler: call.failed, text: call.text });
  },
};

export async function runAgentCli(args: string[], version: string): Promise<number> {
  const [command, ...rest] = args;
  const params = positional(rest);
  if (isBoundToPerson() && rest.includes("--cloud")) throw new AgentUsageError(`${ON_BEHALF_ENV} gilt nur für einen Vault. Mit --cloud läuft der Befehl in einem gebundenen Prozess nicht.`);
  // `agent stale <ordner>` stays the plain-text routine; with --vault or --json (and for --help) it is the JSON command.
  if (isLearningCommand(command) && (command !== "stale" || rest.some((arg) => arg === "--vault" || arg === "--json" || arg === "--help" || arg === "-h"))) {
    return accessScope(`agent ${command}`, () => runLearningCommand(command!, rest, learningDeps));
  }
  switch (command) {
    case "nur-im-auftrag":
      return runOnlyOnBehalf(rest, params);
    case "mcp": {
      const name = flag(rest, "--name") ?? "Agent";
      const targets: KnowledgeTargets = {};
      const vault = flag(rest, "--vault");
      if (vault) targets.vault = await agentVaultService(vault, name);
      const cloud = flag(rest, "--cloud");
      if (cloud) {
        const token = process.env.BLOOMMD_TOKEN?.trim();
        if (!token) throw new AgentUsageError("--cloud braucht ein Zugriffstoken in BLOOMMD_TOKEN (nie als Argument).");
        targets.cloud = cloudService(cloud, flag(rest, "--workspace"), token, name);
        await announceLegacy(rest, targets.cloud);
      }
      if (!targets.vault && !targets.cloud) throw new AgentUsageError("agent mcp braucht --vault <ordner> und/oder --cloud <url>.");
      const recordVault = vault ? resolve(vault) : undefined;
      const key = process.env[AGENT_KEY_ENV];
      const maxText = flagValue(rest, "--schleife-max");
      const loopMaxSteps = maxText === undefined ? undefined : Number(maxText);
      if (loopMaxSteps !== undefined && !(Number.isInteger(loopMaxSteps) && loopMaxSteps >= 1 && loopMaxSteps <= 1000)) throw new AgentUsageError("--schleife-max erwartet eine ganze Zahl von 1 bis 1000.");
      await runMcpServer(
        knowledgeServerOptions(targets, version, recordVault ? (call) => zeichneAuf({ vaultRoot: recordVault, key, kanal: "mcp", werkzeug: call.tool, suche: call.query, fehler: call.failed, text: call.text }) : undefined, { loopMaxSteps }),
      );
      return 0;
    }
    case "gate":
      return runGate(rest);
    case "freigabe":
      return runRelease(rest);
    case "stand":
      return runStand(rest);
    case "lesestand":
      return runLesestand(rest);
    case "context":
      return runStand(["context", ...rest]);
    case "setup": {
      const { service } = await ownerTarget(rest, params);
      if (service.store.kind === "cloud") {
        const config = parseAccessConfig(rest, true);
        const token = await agentToken(service, flag(rest, "--agent"));
        await warnUnknownAreas(service, config);
        const rights = await service.cloudAgent().setRights(token.tokenId, config);
        console.log(JSON.stringify({ ok: true, agent: token.agentName, tokenId: token.tokenId, rights, ...noAccessNote(rights) }, null, 2));
        return 0;
      }
      const code = await runVaultSetup(rest, service.store.stateDir);
      if (code === 0) await warnUnknownAreas(service, parseAccessConfig(rest, true));
      return code;
    }
    case "rights": {
      const { service } = await ownerTarget(rest, params);
      if (service.store.kind === "cloud") {
        const selector = flag(rest, "--agent");
        const tokens = (await service.cloudAgent().tokens()).filter((token) => !selector || token.tokenId === selector || token.agentName.toLowerCase() === selector.trim().toLowerCase());
        console.log(JSON.stringify(tokens.map(({ tokenId, tokenName, agentName, scope, configured, rights }) => ({ agent: agentName, tokenId, tokenName, scope, configured, rights, ...(configured ? {} : { recht: NO_ENTRY_RIGHT }) })), null, 2));
        return 0;
      }
      return runVaultRights(rest, service.store.stateDir);
    }
    case "proposals": {
      console.log(JSON.stringify(await (await ownerTarget(rest, params)).service.listProposals(), null, 2));
      return 0;
    }
    case "approve":
    case "reject": {
      const { service, args: [id] } = await ownerTarget(rest, params);
      const reviewer = flag(rest, "--reviewer");
      // A vault has no accounts: the owner names themselves. In the cloud the server names the signed-in owner.
      if (service.store.kind !== "cloud" && !reviewer?.trim()) throw new AgentUsageError("--reviewer <name> fehlt.");
      if (!id) throw new AgentUsageError("Vorschlags-ID fehlt.");
      const result = command === "approve" ? await service.applyProposal(id, reviewer ?? "", { overwrite: rest.includes("--overwrite") }) : await service.rejectProposal(id, reviewer ?? "", flag(rest, "--reason"));
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    case "team": {
      if (params[0] !== "init") throw new AgentUsageError("Unbekannter Befehl: agent team. Möglich: agent team init <ziel> <team> [--owner <name>] [--reviewer <id>]....");
      const { service, args: [team] } = await ownerTarget(rest, params.slice(1));
      if (!team) throw new AgentUsageError("Teamname fehlt: agent team init <ziel> <team> [--owner <name>] [--reviewer <id>]....");
      if (!isTeamName(team)) throw new AgentUsageError(`Teamname "${team}" ist nicht erlaubt: nur a-z, 0-9 und - (kein /, kein .., keine Leerzeichen), höchstens 64 Zeichen. Nichts angelegt.`);
      const owner = flagValue(rest, "--owner");
      const reviewers = flagValues(rest, "--reviewer");
      try {
        console.log(JSON.stringify({ ok: true, ...(await service.teamInit({ team, owner, reviewers })) }, null, 2));
      } catch (error) {
        if (isKnowledgeInputError(error)) throw new AgentUsageError(error.message);
        throw error;
      }
      return 0;
    }
    case "migrate":
      return runMigrate(rest, params);
    case "due": {
      const days = Number(flag(rest, "--days") ?? 0);
      console.log(await dueSummary((await ownerTarget(rest, params)).service, Number.isFinite(days) && days >= 0 ? days : 0));
      return 0;
    }
    case "tasks": {
      // An unread switch (e.g. `--status=blocked` or `-status`) would list every task as if it were filtered.
      // A value after a valued switch is not a switch (`--owner -Max`); a lone "-" is no switch either.
      const unknown = rest.find((arg, index) => {
        if (!arg.startsWith("-") || arg === "-" || TASKS_FLAGS.has(arg)) return false;
        const previous = rest[index - 1];
        return !(previous !== undefined && TASKS_FLAGS.has(previous) && previous !== "--auch-ohne-frist" && !arg.startsWith("--"));
      });
      if (unknown) throw new AgentUsageError(`Unbekannter Schalter "${unknown}" für agent tasks. Möglich: ${[...TASKS_FLAGS].join(", ")}; Schalter beginnen mit zwei Strichen, Werte stehen nach einem Leerzeichen (--status blocked).`);
      const owner = flagValue(rest, "--owner");
      const until = flagValue(rest, "--faellig-bis");
      if (until !== undefined && !isIsoDate(until)) throw new AgentUsageError(`--faellig-bis erwartet ein Datum im Format YYYY-MM-DD, nicht "${until}".`);
      const status = flagValue(rest, "--status")?.split(",").map((entry) => {
        const known = KNOWLEDGE_TASK_STATUSES.find((value) => value === entry.trim());
        if (!known) throw new AgentUsageError(`--status erwartet eine Liste aus ${KNOWLEDGE_TASK_STATUSES.join(", ")}, nicht "${entry}".`);
        return known;
      });
      const vault = flagValue(rest, "--vault");
      if (vault !== undefined && flag(rest, "--cloud")) throw new AgentUsageError("--vault und --cloud schließen sich bei agent tasks aus.");
      // `--vault` is the agent's form (its key limits the result); the folder as first argument is the owner's view.
      const service = vault !== undefined ? await agentVaultService(vault, "Owner (CLI)") : (await ownerTarget(rest, params)).service;
      console.log(JSON.stringify(await accessScope("agent tasks", () => service.tasks({ owner, status, dueBefore: until, includeUndated: rest.includes("--auch-ohne-frist") })), null, 2));
      return 0;
    }
    case "changed": {
      const unknown = rest.find((arg) => arg.startsWith("--") && !CHANGED_FLAGS.has(arg));
      if (unknown) throw new AgentUsageError(`Unbekannter Schalter "${unknown}" für agent changed. Möglich: ${[...CHANGED_FLAGS].join(", ")}.`);
      const since = flagValue(rest, "--since");
      if (since === undefined) throw new AgentUsageError("agent changed braucht --since <ISO-Datum oder -Zeit>.");
      const limit = flagValue(rest, "--limit");
      const vault = flagValue(rest, "--vault");
      // As for `tasks`: `--vault` is the agent's form (its key limits the result), the folder is the owner's view.
      if (vault === undefined) await requireOwnerView(positional(rest)[0]);
      const service = vault !== undefined ? await agentVaultService(vault, "Owner (CLI)") : vaultService(positional(rest)[0]);
      console.log(JSON.stringify(await accessScope("agent changed", () => service.changedMaps({ since, area: flagValue(rest, "--area"), limit: limit === undefined ? undefined : Number(limit), cursor: flagValue(rest, "--cursor") })), null, 2));
      return 0;
    }
    case "stale": {
      const days = Number(flag(rest, "--days") ?? 0);
      console.log(await staleSummary((await ownerTarget(rest, params)).service, Number.isInteger(days) && days >= 0 ? days : 0, new Date(), { withoutOwner: rest.includes("--ohne-owner") }));
      return 0;
    }
    case "log": {
      const limit = Number(flag(rest, "--limit") ?? 20);
      const { service } = await ownerTarget(rest, params);
      const count = Number.isFinite(limit) ? limit : 20;
      if (service.store.kind === "cloud") {
        const selector = flag(rest, "--agent");
        const tokenId = selector ? (await agentToken(service, selector)).tokenId : undefined;
        console.log(JSON.stringify(await service.ownerChanges(count, tokenId), null, 2));
        return 0;
      }
      // Vault: the change log and, next to it, every allowed and denied access (never map content).
      const selector = flag(rest, "--agent");
      const changes = (await service.changes(selector === undefined ? count : Number.MAX_SAFE_INTEGER)).changes;
      const wanted = selector === undefined ? undefined : selector.trim().toLowerCase();
      console.log(JSON.stringify({ changes: wanted === undefined ? changes : changes.filter((entry) => String(entry.agent ?? "").toLowerCase() === wanted).slice(0, count), access: await service.accessLog(count, selector) }, null, 2));
      return 0;
    }
    case "undo": {
      const { service, args: [changeId] } = await ownerTarget(rest, params);
      if (!changeId) throw new AgentUsageError("Change-ID fehlt.");
      // The owner may undo any change, including approved proposals (the agent may not).
      console.log(JSON.stringify(await service.undo(changeId, { asOwner: true }), null, 2));
      return 0;
    }
    case "update-node": {
      const { service, args: [path, nodeId] } = await ownerTarget(rest, params);
      if (!path || !nodeId) throw new AgentUsageError("update-node braucht <map-pfad> und <knoten-id>.");
      const raw = flag(rest, "--patch");
      if (!raw) throw new AgentUsageError("--patch <json> fehlt (oder - für stdin).");
      let patch: unknown;
      try {
        patch = JSON.parse(raw === "-" ? readFileSync(0, "utf8") : raw);
      } catch {
        throw new AgentUsageError("--patch ist kein gültiges JSON.");
      }
      console.log(JSON.stringify(await service.updateNode({ path, nodeId, patch, version: flag(rest, "--version"), reason: flag(rest, "--reason"), source: flag(rest, "--source") }), null, 2));
      return 0;
    }
    default:
      throw new AgentUsageError(`Unbekannter Agent-Befehl: ${command ?? "(keiner)"}\n\n${AGENT_USAGE}`);
  }
}

const GATE_FLAGS = {
  start: new Set(["--cloud", "--workspace", "--task", "--area", "--limit"]),
  finish: new Set(["--cloud", "--workspace", "--task", "--nichts-neues"]),
};

const RELEASE_ACTIONS = ["liste", "beantragen", "freigeben", "ablehnen"] as const;
const RELEASE_FLAGS = new Set(["--cloud", "--workspace", "--area", "--grund", "--version"]);

/** `agent freigabe liste|beantragen|freigeben|ablehnen <ziel> [<pfad>]` (#636): the release of knowledge maps, see `KnowledgeService.decideRelease`. */
async function runRelease(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (rest.includes("--als") || rest.includes("--anzeige")) return runReleaseAsPerson(sub, rest);
  if (!sub || !(RELEASE_ACTIONS as readonly string[]).includes(sub)) throw new AgentUsageError(`Unbekannter Befehl: agent freigabe ${sub ?? "(keiner)"}. Möglich: ${RELEASE_ACTIONS.join(", ")}.`);
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (!RELEASE_FLAGS.has(arg)) throw new AgentUsageError(`Unbekannter Schalter "${arg}" für agent freigabe ${sub}. Möglich: ${[...RELEASE_FLAGS].join(", ")}.`);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--")) throw new AgentUsageError(`${arg} braucht einen Wert.`);
    if (values.has(arg)) throw new AgentUsageError(`${arg} darf nur einmal vorkommen.`);
    values.set(arg, value);
    index += 1;
  }
  const cloud = values.get("--cloud");
  if (values.has("--workspace") && !cloud) throw new AgentUsageError("--workspace gehört zu --cloud <url>.");
  // Vault: <ziel> [<pfad>]; cloud: [<pfad>] (the target is --cloud).
  const target = cloud ? undefined : positional[0];
  const path = cloud ? positional[0] : positional[1];
  if (!cloud && !target) throw new AgentUsageError("Ziel fehlt: Vault-Ordner oder --cloud <url> [--workspace <id>].");
  if (positional.length > (cloud ? 0 : 1) + (sub === "liste" ? 0 : 1)) throw new AgentUsageError(`Zu viele Angaben für agent freigabe ${sub} (ein Ziel: Vault-Ordner oder --cloud <url>${sub === "liste" ? "" : ", dazu der Pfad der Map"}).`);
  if (sub !== "liste" && !path) throw new AgentUsageError(`agent freigabe ${sub} braucht den Pfad der Map.`);
  if (sub !== "liste" && values.has("--area")) throw new AgentUsageError("--area gehört nur zu agent freigabe liste.");
  let service: KnowledgeService;
  if (cloud) {
    const token = process.env.BLOOMMD_TOKEN?.trim();
    if (!token) throw new AgentUsageError("--cloud braucht ein Zugriffstoken in BLOOMMD_TOKEN (nie als Argument).");
    service = cloudService(cloud, values.get("--workspace"), token, "Agent");
    await announceLegacy(["--cloud", cloud, ...(values.has("--workspace") ? ["--workspace", values.get("--workspace")!] : [])], service);
  } else {
    service = await agentVaultService(target, "Agent");
  }
  const meta = { ...(values.has("--grund") ? { reason: values.get("--grund") } : {}), ...(values.has("--version") ? { version: values.get("--version") } : {}) };
  const result = await accessScope(`agent freigabe ${sub}`, async () => {
    if (sub === "liste") return service.releaseQueue(values.get("--area") ?? "");
    if (sub === "beantragen") return service.requestRelease({ path: path!, ...meta });
    return service.decideRelease({ path: path!, action: sub === "freigeben" ? "freigeben" : "ablehnen", ...meta });
  });
  console.log(JSON.stringify(result, null, 2));
  return "ok" in result && result.ok === false ? 1 : 0;
}

const PERSON_FLAGS = ["--als", "--anzeige", "--version"] as const;

/** `agent freigabe freigeben|ablehnen <vault> <pfad> --als … --anzeige … --version …` (#1475), see `release-as-person.ts`. */
async function runReleaseAsPerson(sub: string | undefined, args: string[]): Promise<number> {
  // First of all: any set key, also an empty or wrong one, means an agent.
  if (process.env[AGENT_KEY_ENV] !== undefined || isBoundToPerson()) {
    console.log(JSON.stringify({ ok: false, code: "nur_owner", message: `Für eine Person entscheidet nur der Owner: ${AGENT_KEY_ENV} darf nicht gesetzt sein.` }, null, 2));
    return 1;
  }
  if (sub !== "freigeben" && sub !== "ablehnen") throw new AgentUsageError("--als und --anzeige gehören nur zu agent freigabe freigeben und ablehnen.");
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    if (arg !== "--grund" && !(PERSON_FLAGS as readonly string[]).includes(arg)) throw new AgentUsageError(`Schalter "${arg}" passt nicht zu --als. Möglich: ${PERSON_FLAGS.join(", ")}, --grund (nur Vault, kein --cloud).`);
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new AgentUsageError(`${arg} braucht einen Wert.`);
    if (values.has(arg)) throw new AgentUsageError(`${arg} darf nur einmal vorkommen.`);
    values.set(arg, value);
    index += 1;
  }
  if (PERSON_FLAGS.some((name) => !values.has(name))) throw new AgentUsageError(`${PERSON_FLAGS.join(", ")} gehören zusammen.`);
  const [vault, path, ...more] = positional;
  if (!vault || !path || more.length > 0) throw new AgentUsageError(`agent freigabe ${sub} --als braucht den Vault-Ordner und den Pfad der Map.`);
  if (!(await stat(vault).then((info) => info.isDirectory(), () => false))) throw new AgentUsageError(`Vault-Ordner nicht gefunden: ${vault}`);
  const result = await releaseAsPerson({ vault: resolve(vault), path, action: sub, kennung: values.get("--als")!, anzeige: values.get("--anzeige")!, version: values.get("--version")!, reason: values.get("--grund") });
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

const STAND_VALUE_FLAGS = new Set(["--vault", "--cloud", "--workspace", "--stand"]);
/** Only for `agent context` without `--stand` (#1300). */
const CONTEXT_VALUE_FLAGS = new Set(["--bereich", "--max-zeichen"]);

/** The caller of a stand command: the owner (a vault without agent key, an unlimited cloud token) or an agent with its rights. */
async function standContext(values: Map<string, string>): Promise<StandContext> {
  const cloud = values.get("--cloud");
  if (cloud) {
    const token = process.env.BLOOMMD_TOKEN?.trim();
    if (!token) throw new AgentUsageError("--cloud braucht ein Zugriffstoken in BLOOMMD_TOKEN (nie als Argument).");
    const service = cloudService(cloud, values.get("--workspace"), token, "Agent");
    await announceLegacy(["--cloud", cloud, ...(values.has("--workspace") ? ["--workspace", values.get("--workspace")!] : [])], service);
    return { service, store: service.store, owner: (await service.cloudAgent().selfRights()).unrestricted };
  }
  const vault = values.get("--vault");
  if (!vault) throw new AgentUsageError("Ziel fehlt: --vault <ordner> oder --cloud <url> [--workspace <id>].");
  const key = process.env[AGENT_KEY_ENV];
  // As for the search (#668): only without the variable is the caller the person. Every key, even an unknown or empty one, is an
  // agent, and so is every call of a process bound to a person.
  if (key === undefined && !isBoundToPerson()) {
    const service = vaultService(vault);
    return { service, store: service.store, owner: true };
  }
  return { service: await agentVaultService(vault, "Agent", key), store: new VaultKnowledgeStore(resolve(vault)), owner: false };
}

/** `agent lesestand <vault> <ordner> [--fuer <agent>]` (#1474): see `agent-lesestand.ts`. JSON on stdout, a refusal is `ok: false` with `code`, exit 1. */
async function runLesestand(args: string[]): Promise<number> {
  const positionals: string[] = [];
  let fuer: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--fuer") {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) throw new AgentUsageError("--fuer braucht einen Wert.");
      if (fuer !== undefined) throw new AgentUsageError("--fuer darf nur einmal vorkommen.");
      fuer = value;
      index += 1;
    } else if (arg.startsWith("--")) {
      throw new AgentUsageError(`Unbekannter Schalter "${arg}" für agent lesestand.`);
    } else {
      positionals.push(arg);
    }
  }
  const [vault, ordner] = positionals;
  if (positionals.length !== 2 || !vault || !ordner) throw new AgentUsageError("agent lesestand <vault> <ordner> [--fuer <agent>]");
  try {
    const result = await exportLesestand({ vault, ordner, fuer, key: process.env[AGENT_KEY_ENV], agentService: (dir, key) => agentVaultService(dir, "Agent", key) });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    if (!(error instanceof LesestandError)) throw error;
    console.log(JSON.stringify({ ok: false, code: error.code, fehler: error.message }, null, 2));
    return 1;
  }
}

/** `agent stand <befehl> …` and `agent context --stand <name>` (#1299): see `agent-stand.ts`. JSON on stdout, a refusal is `ok: false` with `code`, exit 1. */
async function runStand(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const isContext = sub === "context";
  if (!isContext && !(STAND_COMMANDS as readonly string[]).includes(sub ?? "")) throw new AgentUsageError(`Unbekannter Befehl: agent stand ${sub ?? "(keiner)"}. Möglich: ${STAND_COMMANDS.join(", ")}.`);
  const values = new Map<string, string>();
  const positionals: string[] = [];
  let withContent = false;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (arg === "--inhalt" && sub === "zeigen") {
      withContent = true;
    } else if (arg.startsWith("--")) {
      if (!(STAND_VALUE_FLAGS.has(arg) || (isContext && CONTEXT_VALUE_FLAGS.has(arg))) || (arg === "--stand" && !isContext)) throw new AgentUsageError(`Unbekannter Schalter "${arg}" für agent ${isContext ? "context" : `stand ${sub}`}.`);
      const value = rest[index + 1];
      if (value === undefined || value.startsWith("--")) throw new AgentUsageError(`${arg} braucht einen Wert.`);
      if (values.has(arg)) throw new AgentUsageError(`${arg} darf nur einmal vorkommen.`);
      values.set(arg, value);
      index += 1;
    } else {
      positionals.push(arg);
    }
  }
  if (values.has("--workspace") && !values.has("--cloud")) throw new AgentUsageError("--workspace gehört zu --cloud <url>.");
  const arity: Record<string, [number, number]> = { anlegen: [2, Infinity], liste: [0, 0], zeigen: [1, 1], vergleich: [2, 2], zuruecksetzen: [1, 1], export: [2, 2], import: [1, 1], context: [0, 0] };
  const [min, max] = arity[sub!]!;
  if (positionals.length < min || positionals.length > max) throw new AgentUsageError(`agent stand ${sub}: falsche Anzahl Angaben. ${sub === "anlegen" ? "agent stand anlegen <name> <karte…>" : sub === "vergleich" ? "agent stand vergleich <a> <b>" : sub === "export" ? "agent stand export <name> <ordner>" : sub === "import" ? "agent stand import <ordner>" : sub === "liste" ? "agent stand liste" : `agent stand ${sub} <name>`}`);
  const print = (result: unknown): number => {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  };
  try {
    if (isContext && values.has("--stand") && (values.has("--bereich") || values.has("--max-zeichen"))) throw new AgentUsageError("--stand liefert genau den eingefrorenen Stand; --bereich und --max-zeichen gehören zu agent context ohne --stand.");
    const context = await standContext(values);
    return await accessScope(`agent ${isContext ? "context" : `stand ${sub}`}`, async () => {
      if (isContext && !values.has("--stand")) {
        // #1300: the start knowledge of the agent: start page and the released cards it links to.
        const result = await context.service.agentContext({ bereich: values.get("--bereich"), maxZeichen: values.get("--max-zeichen") });
        console.log(JSON.stringify(result, null, 2));
        return result.ok ? 0 : 1;
      }
      if (isContext) return print(await standContent(context, values.get("--stand")!));
      const [first = "", second = ""] = positionals;
      switch (sub) {
        case "anlegen": return print(await createStand(context, first, positionals.slice(1)));
        case "liste": return print(await listStands(context));
        case "zeigen": return print(await showStand(context, first, { inhalt: withContent }));
        case "vergleich": return print(await compareStands(context, first, second));
        case "zuruecksetzen": return print(await resetToStand(context, first));
        case "export": return print(await exportStand(context, first, second));
        default: return print(await importStand(context, first));
      }
    });
  } catch (error) {
    if (!(error instanceof StandError)) throw error;
    console.log(JSON.stringify({ ok: false, code: error.code, fehler: error.message, ...error.extra }, null, 2));
    return 1;
  }
}

/** `agent gate start|finish <ziel> …`: the gate before and after the work, see `KnowledgeService.gateStart` and `gateFinish`. */
async function runGate(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub !== "start" && sub !== "finish") throw new AgentUsageError(`Unbekannter Befehl: agent gate ${sub ?? "(keiner)"}. Möglich: agent gate start <ziel> --task <id> --area <bereich> [--limit <n>] oder agent gate finish <ziel> --task <id> [--nichts-neues "<grund>"].`);
  const flags = GATE_FLAGS[sub];
  const values = new Map<string, string>();
  const targets: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("--")) {
      targets.push(arg);
      continue;
    }
    if (!flags.has(arg)) throw new AgentUsageError(`Unbekannter Schalter "${arg}" für agent gate ${sub}. Möglich: ${[...flags].join(", ")}.`);
    const value = rest[index + 1];
    if (value === undefined || (value.startsWith("--") && !(arg === "--nichts-neues" && value === ""))) throw new AgentUsageError(`${arg} braucht einen Wert.`);
    if (values.has(arg)) throw new AgentUsageError(`${arg} darf nur einmal vorkommen.`);
    values.set(arg, value);
    index += 1;
  }
  let startInput: ReturnType<typeof parseGateStartInput> | undefined;
  let finishInput: ReturnType<typeof parseGateFinishInput> | undefined;
  try {
    if (sub === "start") startInput = parseGateStartInput({ task: values.get("--task"), area: values.get("--area"), limit: values.get("--limit") });
    else finishInput = parseGateFinishInput({ task: values.get("--task"), nothingNew: values.get("--nichts-neues") });
  } catch (error) {
    if (error instanceof KnowledgeInputError) throw new AgentUsageError(error.message.replace(/^(task|area|limit)\b/, "--$1"));
    throw error;
  }
  const cloud = values.get("--cloud");
  if (values.has("--workspace") && !cloud) throw new AgentUsageError("--workspace gehört zu --cloud <url>.");
  if (targets.length > 1 || (cloud && targets.length > 0)) throw new AgentUsageError(`agent gate ${sub} braucht genau ein Ziel: einen Vault-Ordner oder --cloud <url>.`);
  if (!cloud && targets.length === 0) throw new AgentUsageError("Ziel fehlt: Vault-Ordner oder --cloud <url> [--workspace <id>].");
  let service: KnowledgeService;
  if (cloud) {
    const token = process.env.BLOOMMD_TOKEN?.trim();
    if (!token) throw new AgentUsageError("--cloud braucht ein Zugriffstoken in BLOOMMD_TOKEN (nie als Argument).");
    service = cloudService(cloud, values.get("--workspace"), token, "Agent");
    await announceLegacy(["--cloud", cloud, ...(values.has("--workspace") ? ["--workspace", values.get("--workspace")!] : [])], service);
  } else {
    service = await agentVaultService(targets[0], "Agent");
  }
  if (finishInput) {
    // Green is exit 0, red (findings) exit 1; the JSON with the findings goes to stdout either way.
    const result = await accessScope("agent gate finish", () => service.gateFinish(finishInput));
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  try {
    console.log(JSON.stringify(await accessScope("agent gate start", () => service.gateStart(startInput!)), null, 2));
    return 0;
  } catch (error) {
    if (!(error instanceof GateAccessDeniedError)) throw error;
    // Nothing but the refusal: no map, no title, no hint whether the area exists.
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
}

/** A rule for an area without a map is most likely a typo and limits nothing yet: say so, never refuse. */
async function warnUnknownAreas(service: KnowledgeService, config: { areas?: Record<string, unknown> }): Promise<void> {
  const areas = new Set(Object.keys(config.areas ?? {}).map(normalizeAreaPath));
  if (areas.size === 0) return;
  const maps = await service.store.list().catch(() => null);
  if (!maps) return;
  for (const area of areas) {
    if (!maps.some((map) => areaCovers(area, map.area))) process.stderr.write(`Warnung: Im Bereich „${area}“ liegt derzeit keine Karte. Bitte die Schreibweise der Regel prüfen.\n`);
  }
}

/**
 * `agent setup <vault> …`. With `--agent <name>` the rights of that one agent are set: a new name gets its own
 * key (shown once, only the hash is stored), an existing one keeps its key and only gets new rights, other agents
 * are never touched. Without `--agent` the rights are those of calls without a key (the old `agent.json`).
 */
async function runVaultSetup(rest: string[], stateDir: string): Promise<number> {
  const config = parseAccessConfig(rest, true);
  const name = flag(rest, "--agent");
  try {
    if (name !== undefined) {
      if (!name.trim() || name.startsWith("--")) throw new AgentUsageError("--agent braucht einen Namen.");
      const result = await setAgentRights(stateDir, name, config, { newKey: rest.includes("--neuer-schluessel") });
      console.log(JSON.stringify({
        ok: true,
        agent: result.record.name,
        angelegt: result.created,
        rights: { access: result.record.access, areas: result.record.areas },
        ...noAccessNote(result.record),
        ...(result.key
          ? { schluessel: result.key, hinweis: `Der Schlüssel wird nur jetzt angezeigt und nicht gespeichert (nur sein Hash). Der Agent bekommt ihn in ${AGENT_KEY_ENV}; ein alter Schlüssel dieses Agenten ist damit ungültig.` }
          : { hinweis: "Schlüssel unverändert; nur die Rechte dieses Agenten wurden geändert." }),
      }, null, 2));
      return 0;
    }
    // Calls without a key: `kein` locks them out; anything else is the old agent.json (which the Obsidian plugin reads too).
    if (config.access === "kein") {
      if (Object.keys(config.areas ?? {}).length > 0) throw new AgentUsageError("Ohne --agent gilt kein nur für alle Bereiche (ohne --area). Rechte je Bereich, auch kein, gibt es mit --agent <name>.");
      await setWithoutKey(stateDir, "kein");
      console.log(JSON.stringify({ ok: true, agent: null, rights: { access: "kein", areas: {} }, hinweis: "Aufrufe ohne Schlüssel haben keinen Zugriff mehr. agent.json bleibt unverändert." }, null, 2));
      return 0;
    }
    if (Object.values(config.areas ?? {}).includes("kein")) throw new AgentUsageError("Ohne --agent kennt agent.json kein kein je Bereich. Lege dafür einen Agenten an (--agent <name>).");
    const stored = strictAccessConfig(config) as AgentAccessConfig;
    await writeAccessConfig(stateDir, stored);
    await setWithoutKey(stateDir, "agent.json");
    console.log(JSON.stringify({ ok: true, agent: null, rights: stored, hinweis: "Diese Rechte gelten für Aufrufe ohne Schlüssel (agent.json). Rechte je Agent: --agent <name>." }, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof VaultAgentsError) throw new AgentUsageError(error.message);
    throw error;
  }
}

/** `agent rights <vault> [--agent <name>]`: the rights of one agent, or all agents and what calls without a key get. */
async function runVaultRights(rest: string[], stateDir: string): Promise<number> {
  const files = nodeStateFiles(stateDir);
  const file = await readAgentsFile(files).catch((error: unknown) => {
    throw new AgentUsageError(error instanceof Error ? error.message : String(error));
  });
  const view = (agent: (typeof file.agents)[number]) => ({ agent: agent.name, access: agent.access, areas: agent.areas, nurImAuftrag: agent.nurImAuftrag === true, schluesselAusgestellt: agent.keyIssuedAt, rechteGeaendert: agent.updatedAt });
  const selector = flag(rest, "--agent");
  if (selector !== undefined) {
    const wanted = selector.normalize("NFC").trim().toLowerCase();
    const agent = file.agents.find((entry) => entry.name.normalize("NFC").toLowerCase() === wanted);
    if (!agent) throw new AgentUsageError(`Kein Agent „${selector}“ in diesem Vault.${file.agents.length ? ` Agenten: ${file.agents.map((entry) => entry.name).join(", ")}` : " Lege einen mit agent setup <vault> --agent <name> --access … an."}`);
    console.log(JSON.stringify(view(agent), null, 2));
    return 0;
  }
  const legacy = file.withoutKey === "kein" ? null : await readLegacyRights(files);
  console.log(JSON.stringify({
    ohneSchluessel: legacy ? { access: legacy.access, areas: legacy.areas ?? {}, quelle: "agent.json" } : { access: "kein", areas: {}, quelle: file.withoutKey === "kein" ? "gesperrt" : "keine agent.json" },
    agenten: file.agents.map(view),
  }, null, 2));
  return 0;
}

/**
 * `agent migrate --cloud … --agent <name> [--apply | --discard]`: decides about the rights an agent had
 * in `agent.json` before they moved to the server. Without a flag nothing changes. `--apply` sets
 * exactly the old local rights, only for an agent token whose rights the owner has not set yet;
 * `--discard` keeps the server's rights. Local log and proposals stay where they are.
 */
async function runMigrate(rest: string[], params: string[]): Promise<number> {
  if (!flag(rest, "--cloud")) throw new AgentUsageError("agent migrate gilt nur für --cloud <url> [--workspace <id>].");
  const apply = rest.includes("--apply");
  const discard = rest.includes("--discard");
  if (apply && discard) throw new AgentUsageError("--apply und --discard schließen sich aus.");
  const { service } = await ownerTarget(rest, params);
  const stateDir = service.store.stateDir;
  const state = await readLegacyCloudState(stateDir);
  if (!state) {
    console.log(`Nichts zu übernehmen: ${stateDir} enthält keine lokalen Rechte, Vorschläge oder Protokolle.`);
    return 0;
  }
  const marker = await readMigrationMarker(stateDir);
  if (marker && marker.decision !== "announced") {
    console.log(`Schon entschieden (${marker.at}): ${marker.decision === "migrated" ? `lokale Rechte wurden für „${marker.agent}“ auf den Server übernommen` : "lokale Rechte wurden verworfen"}. Die Altdaten in ${stateDir} bleiben unverändert liegen.`);
    return 0;
  }
  if (!apply && !discard) {
    console.log([
      `Lokale Rechte in ${stateDir}: ${describeRights(state.rights)}.`,
      "Noch nichts geändert. Auf dem Server gilt bis dahin das dort gesetzte Recht (ohne Eintrag: kein).",
      `  --apply    setzt für den Agent-Token genau diese Rechte (nur wenn der Besitzer dort noch nichts gesetzt hat)`,
      `  --discard  verwirft die lokalen Rechte; Altdaten bleiben liegen`,
    ].join("\n"));
    return 0;
  }
  if (discard) {
    await writeMigrationMarker(stateDir, "discarded");
    console.log(`Verworfen: Die lokalen Rechte (${describeRights(state.rights)}) gelten nicht mehr; auf dem Server gilt das dort gesetzte Recht (ohne Eintrag: kein). ${state.hasLog || state.proposals > 0 ? "Protokoll und Vorschläge in " : "Der Ordner "}${stateDir} bleiben unverändert liegen.`);
    return 0;
  }
  const token = await agentToken(service, flag(rest, "--agent"));
  if (token.configured) {
    throw new AgentUsageError(`Für „${token.agentName}“ sind auf dem Server schon Rechte gesetzt (${describeRights(token.rights)}). Sie werden nicht überschrieben, damit nichts stillschweigend erweitert wird. Ändere sie mit \`agent setup\` oder im Browser, oder verwirf die lokalen Rechte mit --discard.`);
  }
  const rights = await service.cloudAgent().setRights(token.tokenId, strictAccessConfig(takeOverRights(state.rights)));
  await writeMigrationMarker(stateDir, "migrated", token.agentName);
  console.log(`Übernommen für „${token.agentName}“: ${describeRights(rights)} (höchstens die bisherigen lokalen Rechte). ${state.hasLog || state.proposals > 0 ? "Protokoll und Vorschläge in " : "Der Ordner "}${stateDir} bleiben unverändert liegen; sie wurden nicht auf den Server übernommen.`);
  return 0;
}

function isoDay(offsetDays: number, from = new Date()): string {
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * Open tasks due within `days` (0 = today) plus overdue ones, as a short message; `NO_REPLY` when
 * there is nothing, so a scheduled routine stays silent. A folder that did not load is something to
 * report (#1291): its tasks are unknown, so the answer is never `NO_REPLY` then.
 */
export async function dueSummary(service: KnowledgeService, days: number, now = new Date()): Promise<string> {
  const today = isoDay(0, now);
  const { tasks, unavailableFolders } = await service.tasks({ dueBefore: isoDay(days, now), now });
  const missing = missingFolderLines(unavailableFolders);
  if (tasks.length === 0 && missing.length === 0) return "NO_REPLY";
  const blocked = (task: (typeof tasks)[number]) => task.status !== "blocked" ? "" : ` [blockiert${task.blockedBy ? `: ${task.blockedBy.replace(/\s+/g, " ")}` : ""}]`;
  const line = (task: (typeof tasks)[number]) => `• ${task.title}${task.assignee ? ` (${task.assignee})` : ""} – ${task.mapTitle}${task.due && task.due < today ? `, seit ${task.due}` : ""}${blocked(task)}`;
  const overdue = tasks.filter((task) => task.due! < today);
  const due = tasks.filter((task) => task.due! >= today);
  return [
    "📋 BloomMD-Aufgaben",
    ...(overdue.length ? ["", `Überfällig (${overdue.length}):`, ...overdue.map(line)] : []),
    ...(due.length ? ["", days === 0 ? `Heute fällig (${due.length}):` : `Fällig bis ${isoDay(days, now)} (${due.length}):`, ...due.map(line)] : []),
    ...missing,
  ].join("\n");
}

/**
 * Maps whose effective `review_by` (else `stale_after`) has passed (and, with `days`, those expiring
 * within that many days) as a short message; with `withoutOwner` also the knowledge maps without
 * `owner`. `NO_REPLY` when there is nothing, so a scheduled routine stays silent.
 */
export async function staleSummary(service: KnowledgeService, days: number, now = new Date(), options: { withoutOwner?: boolean } = {}): Promise<string> {
  const { stale, withoutOwner = [], unreadable = [], unavailableFolders } = await service.stale({ days, now, withoutOwner: options.withoutOwner });
  const missing = missingFolderLines(unavailableFolders);
  if (stale.length === 0 && withoutOwner.length === 0 && unreadable.length === 0 && missing.length === 0) return "NO_REPLY";
  const line = (entry: (typeof stale)[number]) => `• ${entry.title}${entry.scope ? ` (${entry.scope})` : ""} – ${entry.path}${entry.status ? `, ${entry.status}` : ""}, ${entry.daysOverdue > 0 ? `seit ${entry.review_by} (${entry.daysOverdue} ${entry.daysOverdue === 1 ? "Tag" : "Tage"} überfällig)` : entry.daysOverdue === 0 ? "heute abgelaufen" : `läuft ab ${entry.stale_after}`}`;
  const expired = stale.filter((entry) => entry.daysOverdue >= 0);
  const expiring = stale.filter((entry) => entry.daysOverdue < 0);
  return [
    "🗂️ BloomMD-Maps zur Prüfung",
    ...(expired.length ? ["", `Abgelaufen (${expired.length}):`, ...expired.map(line)] : []),
    ...(expiring.length ? ["", `Läuft in den nächsten ${days} ${days === 1 ? "Tag" : "Tagen"} ab (${expiring.length}):`, ...expiring.map(line)] : []),
    ...(withoutOwner.length ? ["", `Ohne owner (${withoutOwner.length}):`, ...withoutOwner.map((entry) => `• ${entry.title} – ${entry.path} (${entry.area})`)] : []),
    ...(unreadable.length ? ["", `Nicht lesbar (${unreadable.length}):`, ...unreadable.map((entry) => `• ${entry.title} – ${entry.path}, ${entry.field === "frontmatter" ? "Kopf (YAML) nicht lesbar" : `${entry.field}: ${entry.value!.replace(/\s+/g, " ")}`}`)] : []),
    ...missing,
  ].join("\n");
}
