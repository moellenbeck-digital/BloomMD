/**
 * `agent freigabe freigeben|ablehnen … --als` (#1475): a program that embeds the vault releases or rejects a knowledge map
 * for a person. BloomMD believes the caller who the person is; the caller signs them in. Vault and owner only (checked in
 * the CLI), never an MCP tool. In doubt it refuses. The rules for agents and the web app (`decideKnowledgeRelease`) stay.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { AgentLedger, areaSegments, vaultAreaPath } from "@bloommd/core/agent-ledger";
import { parseFrontmatter } from "@bloommd/core/frontmatter";
import { isKnowledgeMap } from "@bloommd/core/knowledge";
import { applyKnowledgeRelease, effectiveKnowledgeRelease, readKnowledgeRelease, sameKnowledgeName } from "@bloommd/core/knowledge-release";
import { isKnowledgeIndexPath, resolveKnowledgeReviewers } from "@bloommd/core/knowledge-reviewers";
import { hashWikiBody } from "@bloommd/core/wiki";
import { KnowledgeConflictError, KnowledgeMapNotFoundError, nodeStateFiles, safeVaultPath, VaultKnowledgeStore, type KnowledgeDocument, type KnowledgeWriteResult } from "./knowledge-store";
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
  | "karte_nicht_beschreibbar"
  | "grund_ungueltig"
  | "protokoll_fehlgeschlagen";

export type PersonReleaseResult =
  | { ok: false; code: PersonReleaseRefusal; message: string; warnung?: string }
  | { ok: true; path: string; freigabe: "freigegeben" | "abgelehnt"; kennung: string; anzeige: string; selbstfreigabe: SelfRelease; version: string; changeId?: string; freigegeben_von?: string; freigegeben_am?: string; warnung?: string };

class Refused extends Error {
  constructor(readonly code: PersonReleaseRefusal, message: string) {
    super(message);
  }
}

const MAX_VALUE_LENGTH = 120;
const MAX_REASON_LENGTH = 500;
/** Control, format (direction marks, zero width), line separators and other characters nobody sees. */
const UNSAFE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** The ledger label of an owner command. As `autor` it names no person. */
const OWNER_LABEL = "Owner (CLI)";
const OWNER_AUTHOR = /^owner(\s*\(.*\))?$/i;
const WAY = "durch einbettendes Programm";

/** Case, Unicode form and look-alike width forms are ignored, so it rather refuses or marks too much. */
const sameName = (a: string, b: string) => sameKnowledgeName(a.normalize("NFKC"), b.normalize("NFKC"));

function checkValue(value: string, code: "kennung_ungueltig" | "anzeige_ungueltig" | "grund_ungueltig", flag: string, max = MAX_VALUE_LENGTH): void {
  if (value && value === value.trim() && value.length <= max && !UNSAFE_CHARACTERS.test(value)) return;
  throw new Refused(code, `${flag} erwartet eine Zeile ohne Rand-Leerzeichen und ohne Steuer- oder Richtungszeichen, höchstens ${max} Zeichen.`);
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function checkAgentNames(store: VaultKnowledgeStore, names: string[]): Promise<void> {
  const { agents } = await readAgentsFile(nodeStateFiles(store.stateDir)).catch(() => {
    throw new Refused("agenten_unlesbar", "Die Agenten des Vaults (.bloommd/agents.json) sind nicht lesbar.");
  });
  const taken = names.find((name) => agents.some((agent) => sameName(agent.name, name)));
  if (taken !== undefined) throw new Refused("agentenname", `„${taken}“ ist der Name eines Agenten dieses Vaults, nicht einer Person.`);
}

async function readCard(store: VaultKnowledgeStore, path: string): Promise<KnowledgeDocument> {
  const notFound = () => new Refused("karte_nicht_gefunden", `Die Karte „${path}“ gibt es nicht.`);
  try {
    safeVaultPath(path);
  } catch {
    // Outside the vault, hidden or no Markdown file.
    throw notFound();
  }
  return store.read(path).catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof KnowledgeMapNotFoundError || code === "ENOENT" || code === "EISDIR" || code === "ENOTDIR") throw notFound();
    throw error;
  });
}

/**
 * Looks into every folder from the area of the card up to the root itself: the listing of the vault leaves out what is no
 * regular file, and then a list further up would count. Every index must be a regular, readable file whose `reviewers`
 * line is read from its head.
 */
async function checkIndexes(store: VaultKnowledgeStore, path: string): Promise<void> {
  const segments = areaSegments(vaultAreaPath(path));
  for (let depth = segments.length; depth >= 0; depth -= 1) {
    const folder = segments.slice(0, depth).join("/");
    for (const entry of await readdir(join(store.root, folder), { withFileTypes: true })) {
      const name = [folder, entry.name].filter(Boolean).join("/");
      // iCloud keeps a file that is not on this machine as `.<name>.icloud`.
      const evicted = /^\.(.*)\.icloud$/i.exec(entry.name)?.[1];
      if (evicted !== undefined && isKnowledgeIndexPath(evicted)) throw new Error(`${name}: liegt nur in iCloud.`);
      if (entry.name.startsWith(".") || !isKnowledgeIndexPath(entry.name)) continue;
      if (!entry.isFile()) throw new Error(`${name}: ist keine normale Datei.`);
      const { markdown } = await store.read(name);
      if (/^\s*["']?reviewers["']?\s*:/m.test(markdown) && !("reviewers" in parseFrontmatter(markdown).data)) throw new Error(`${name}: \`reviewers\` steht nicht im Kopf.`);
    }
  }
}

/** The list that counts for the area. Every index on the way must be readable, or a list further up could count instead. */
async function reviewersOf(store: VaultKnowledgeStore, path: string): Promise<string[]> {
  let reviewers: string[] | null;
  try {
    const { entries, truncated, unloaded } = await store.listComplete();
    if (truncated || unloaded) throw new Error("Der Vault ließ sich nicht vollständig auflisten.");
    await checkIndexes(store, path);
    ({ reviewers } = await resolveKnowledgeReviewers(vaultAreaPath(path), entries, async (index) => (await store.read(index)).markdown));
  } catch (error) {
    throw new Refused("pruefliste_ungueltig", `Die Prüferliste ist nicht sicher lesbar: ${message(error)}`);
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
  const short = (value: string) => value.slice(0, 200);
  // A reason that breaks the rule is not taken over into the log.
  let person: Record<string, unknown> = { mensch: true, action, weg: WAY, kennung: short(kennung), anzeige: short(anzeige), path: short(input.path) };
  try {
    checkValue(kennung, "kennung_ungueltig", "--als");
    checkValue(anzeige, "anzeige_ungueltig", "--anzeige");
    if (reason !== undefined) checkValue(reason, "grund_ungueltig", "--grund", MAX_REASON_LENGTH);
    person = { ...person, ...(reason === undefined ? {} : { reason }) };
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

    // No decision without a trace: the log takes the line before the card changes.
    const decision = { ...person, path: document.path, beforeVersion: document.version, selbstfreigabe };
    await ledger.log({ event: "release_person", zustand: "begonnen", ...decision }).catch((error: unknown) => {
      throw new Refused("protokoll_fehlgeschlagen", `Das Protokoll ist nicht schreibbar, die Karte bleibt unverändert: ${message(error)}`);
    });
    let written: KnowledgeWriteResult;
    try {
      await options.beforeWrite?.();
      // Writes only over the version that was checked, under the file lock.
      written = await store.write(document.path, next, document.version);
    } catch (error) {
      if (error instanceof KnowledgeConflictError) throw outdated();
      throw new Refused("karte_nicht_beschreibbar", `Die Karte „${document.path}“ ließ sich nicht schreiben: ${message(error)}`);
    }

    // The card is decided now; what fails from here on is reported, not thrown.
    const warnings: string[] = [];
    let changeId: string | undefined;
    try {
      // "approved": a person's decision, which no agent can undo; the owner can.
      changeId = await ledger.remember({ origin: "approved", tool: `agent freigabe ${action} (approved by ${kennung})`, path: document.path, before: document.markdown, afterVersion: written.version, reason });
    } catch (error) {
      warnings.push(`Der Verlauf ließ sich nicht schreiben, undo ist nicht möglich: ${message(error)}`);
    }
    await ledger.log({ event: "release_person", zustand: "abgeschlossen", ...decision, version: written.version, fileChangedAt: written.fileChangedAt, changeId }).catch((error: unknown) => {
      warnings.push(`Das Protokoll ließ sich nicht abschließen, dort steht nur der Beginn: ${message(error)}`);
    });
    return {
      ok: true,
      path: document.path,
      freigabe: action === "freigeben" ? "freigegeben" : "abgelehnt",
      kennung,
      anzeige,
      selbstfreigabe,
      version: written.version,
      ...(changeId === undefined ? {} : { changeId }),
      ...(action === "freigeben" ? { freigegeben_von: anzeige, freigegeben_am: today } : {}),
      ...(warnings.length === 0 ? {} : { warnung: warnings.join(" ") }),
    };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const zustand = error.code === "karte_nicht_beschreibbar" || error.code === "version_veraltet" ? { zustand: "fehlgeschlagen" } : {};
    const warnung = await ledger.log({ event: "release_person_refused", ...zustand, ...person, code: error.code }).then(
      () => undefined,
      (failure: unknown) => `Die Ablehnung ließ sich nicht protokollieren: ${message(failure)}`,
    );
    return { ok: false, code: error.code, message: error.message, ...(warnung === undefined ? {} : { warnung }) };
  }
}
