/**
 * `agent freigabe freigeben|ablehnen … --als` (#1475): a program that embeds the vault releases or rejects a knowledge map
 * for a person. BloomMD believes the caller who the person is; the caller signs them in. Vault and owner only (checked in
 * the CLI), never an MCP tool. In doubt it refuses. The rules for agents and the web app (`decideKnowledgeRelease`) stay.
 */
import { AgentLedger, vaultAreaPath } from "@bloommd/core/agent-ledger";
import { isKnowledgeMap } from "@bloommd/core/knowledge";
import { applyKnowledgeRelease, effectiveKnowledgeRelease, readKnowledgeRelease, sameKnowledgeName } from "@bloommd/core/knowledge-release";
import { resolveKnowledgeReviewers } from "@bloommd/core/knowledge-reviewers";
import { hashWikiBody } from "@bloommd/core/wiki";
import { KnowledgeConflictError, KnowledgeMapNotFoundError, nodeStateFiles, VaultKnowledgeStore, type KnowledgeDocument } from "./knowledge-store";
import { readAgentsFile } from "./vault-agents";

export interface PersonRelease {
  vault: string;
  path: string;
  action: "freigeben" | "ablehnen";
  /** What the reviewer list knows the person by. */
  kennung: string;
  /** What the map shows as `freigegeben_von`. */
  anzeige: string;
  /** The version of the map the person has seen. */
  version: string;
  reason?: string;
}

export type SelfRelease = boolean | "unbekannt";

export type PersonReleaseRefusal =
  | "kennung_ungueltig"
  | "anzeige_ungueltig"
  | "agenten_unlesbar"
  | "agentenname"
  | "karte_nicht_gefunden"
  | "keine_wissens_map"
  | "pruefliste_fehlt"
  | "pruefliste_ungueltig"
  | "kein_pruefer"
  | "version_veraltet"
  | "karte_nicht_beschreibbar";

export type PersonReleaseResult =
  | { ok: false; code: PersonReleaseRefusal; message: string }
  | { ok: true; path: string; freigabe: "freigegeben" | "abgelehnt"; kennung: string; anzeige: string; selbstfreigabe: SelfRelease; version: string; changeId: string; freigegeben_von?: string; freigegeben_am?: string };

class Refused extends Error {
  constructor(readonly code: PersonReleaseRefusal, message: string) {
    super(message);
  }
}

const MAX_VALUE_LENGTH = 120;
/** Control, format (direction marks, zero width), line separators and other characters nobody sees. */
const UNSAFE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** The ledger label of an owner command. As `autor` it names no person. */
const OWNER_LABEL = "Owner (CLI)";
const OWNER_AUTHOR = /^owner(\s*\(.*\))?$/i;
const WAY = "durch einbettendes Programm";

/** Case, Unicode form and look-alike width forms are ignored, so it rather refuses or marks too much. */
const sameName = (a: string, b: string) => sameKnowledgeName(a.normalize("NFKC"), b.normalize("NFKC"));

function checkValue(value: string, code: "kennung_ungueltig" | "anzeige_ungueltig", flag: string): void {
  if (value && value === value.trim() && value.length <= MAX_VALUE_LENGTH && !UNSAFE_CHARACTERS.test(value)) return;
  throw new Refused(code, `${flag} erwartet eine Zeile ohne Rand-Leerzeichen und ohne Steuer- oder Richtungszeichen, höchstens ${MAX_VALUE_LENGTH} Zeichen.`);
}

async function checkAgentNames(store: VaultKnowledgeStore, names: string[]): Promise<void> {
  const { agents } = await readAgentsFile(nodeStateFiles(store.stateDir)).catch(() => {
    throw new Refused("agenten_unlesbar", "Die Agenten des Vaults (.bloommd/agents.json) sind nicht lesbar.");
  });
  const taken = names.find((name) => agents.some((agent) => sameName(agent.name, name)));
  if (taken !== undefined) throw new Refused("agentenname", `„${taken}“ ist der Name eines Agenten dieses Vaults, nicht einer Person.`);
}

async function readCard(store: VaultKnowledgeStore, path: string): Promise<KnowledgeDocument> {
  return store.read(path).catch((error: unknown) => {
    if (error instanceof KnowledgeMapNotFoundError || (error as NodeJS.ErrnoException).code === "ENOENT") throw new Refused("karte_nicht_gefunden", `Die Karte „${path}“ gibt es nicht.`);
    throw error;
  });
}

/** The list that counts for the area. Every index on the way must be readable, or a list further up could count instead. */
async function reviewersOf(store: VaultKnowledgeStore, path: string): Promise<string[]> {
  let reviewers: string[] | null;
  try {
    const { entries, truncated, unloaded } = await store.listComplete();
    if (truncated || unloaded) throw new Error("Der Vault ließ sich nicht vollständig auflisten.");
    ({ reviewers } = await resolveKnowledgeReviewers(vaultAreaPath(path), entries, async (index) => (await store.read(index)).markdown));
  } catch (error) {
    throw new Refused("pruefliste_ungueltig", `Die Prüferliste ist nicht sicher lesbar: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (reviewers === null) throw new Refused("pruefliste_fehlt", "Im Bereich gibt es keine Prüferliste (`reviewers` im index.md).");
  return reviewers;
}

function selfRelease(autor: string | undefined, names: string[]): SelfRelease {
  if (autor === undefined) return "unbekannt";
  if (names.some((name) => sameName(name, autor))) return true;
  return OWNER_AUTHOR.test(autor) ? "unbekannt" : false;
}

const outdated = () => new Refused("version_veraltet", "Die Karte wurde seit der angegebenen Version geändert; lies sie neu und entscheide noch einmal.");

/** `beforeWrite` is for tests: something else changes the map after all checks. */
export async function releaseAsPerson(input: PersonRelease, options: { beforeWrite?: () => Promise<void> } = {}): Promise<PersonReleaseResult> {
  const { action, kennung, anzeige, reason } = input;
  const store = new VaultKnowledgeStore(input.vault);
  const ledger = new AgentLedger(nodeStateFiles(store.stateDir), OWNER_LABEL, "vault");
  const person = { mensch: true, action, weg: WAY, ...(reason ? { reason } : {}) };
  try {
    checkValue(kennung, "kennung_ungueltig", "--als");
    checkValue(anzeige, "anzeige_ungueltig", "--anzeige");
    await checkAgentNames(store, [kennung, anzeige]);
    const document = await readCard(store, input.path);
    if (!isKnowledgeMap(document.markdown)) throw new Refused("keine_wissens_map", `„${document.path}“ ist keine Wissens-Map.`);
    const reviewers = await reviewersOf(store, document.path);
    // Only the Kennung counts: the display name is free text.
    if (!reviewers.some((reviewer) => sameKnowledgeName(reviewer, kennung))) throw new Refused("kein_pruefer", `„${kennung}“ steht nicht unter \`reviewers\` im index.md des Bereichs.`);
    if (document.version !== input.version) throw outdated();

    const today = new Date().toISOString().slice(0, 10);
    const next = applyKnowledgeRelease(document.markdown, action === "freigeben" ? { kind: "freigeben", by: anzeige, at: today } : { kind: "ablehnen" });
    const release = readKnowledgeRelease(next);
    const holds = action === "freigeben" ? effectiveKnowledgeRelease(next) === "freigegeben" && release.freigegeben_von === anzeige : release.freigabe === "abgelehnt";
    if (!holds || hashWikiBody(next) !== hashWikiBody(document.markdown)) throw new Refused("karte_nicht_beschreibbar", `Die Freigabefelder lassen sich in „${document.path}“ nicht sicher schreiben.`);
    const selbstfreigabe = selfRelease(readKnowledgeRelease(document.markdown).autor, [kennung, anzeige]);

    await options.beforeWrite?.();
    // Writes only over the version that was checked, under the file lock.
    const written = await store.write(document.path, next, document.version).catch((error: unknown) => {
      if (error instanceof KnowledgeConflictError) throw outdated();
      throw error;
    });
    // "approved": a person's decision, which no agent can undo; the owner can.
    const changeId = await ledger.remember({ origin: "approved", tool: `agent freigabe ${action} (approved by ${kennung})`, path: document.path, before: document.markdown, afterVersion: written.version, reason });
    await ledger.log({ event: "release_person", ...person, kennung, anzeige, path: document.path, beforeVersion: document.version, version: written.version, fileChangedAt: written.fileChangedAt, selbstfreigabe, changeId });
    return {
      ok: true,
      path: document.path,
      freigabe: action === "freigeben" ? "freigegeben" : "abgelehnt",
      kennung,
      anzeige,
      selbstfreigabe,
      version: written.version,
      changeId,
      ...(action === "freigeben" ? { freigegeben_von: anzeige, freigegeben_am: today } : {}),
    };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const short = (value: string) => value.slice(0, 200);
    await ledger.log({ event: "release_person_refused", ...person, kennung: short(kennung), anzeige: short(anzeige), path: short(input.path), code: error.code });
    return { ok: false, code: error.code, message: error.message };
  }
}
