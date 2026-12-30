/**
 * `agent lesestand <vault> <ordner>` (#1474): all released and valid cards of one identity as a folder with a list
 * (`lesestand.json`). The folder is built next to the target and renamed at the end, so it is complete or not there.
 */
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { contentRevision } from "@bloommd/core";
import { foldName } from "@bloommd/core/agent-ledger";
import { readKnowledgeFrontmatter, outlineMarkdown } from "@bloommd/core/knowledge";
import { lesestandExclusion, type LesestandExclusion } from "@bloommd/core/knowledge-lesestand";
import { readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { KnowledgeService } from "./knowledge-service";
import { nodeStateFiles, VaultKnowledgeStore, type VaultFileAccess } from "./knowledge-store";
import { hiddenMasker } from "./lesestand-mask";
import { AccessAudit, accessScope, AGENT_KEY_ENV, agentRightsByName, GuardedVaultStore, readAgentsFile, resolveVaultIdentity, type VaultIdentity } from "./vault-agents";

export const LESESTAND_LIST = "lesestand.json";
/** Frozen copies (#1299) are never part of a Lesestand; hidden folders like `.bloommd` are not listed by the store. */
const FROZEN_AREA = "staende";

export class LesestandError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export interface LesestandInput {
  vault: string;
  ordner: string;
  fuer: string | undefined;
  /** `BLOOMMD_AGENT_KEY`; undefined = not set. */
  key: string | undefined;
  /** The vault as the agent of `key` sees it. */
  agentService: (vault: string, key: string) => Promise<KnowledgeService>;
}

export interface LesestandOptions {
  now?: Date;
  /** Tests: fail in the middle of writing. */
  write?: (path: string, data: string) => Promise<void>;
  /** Tests: the file system of the vault. */
  files?: VaultFileAccess;
  /** Tests: change something after everything is written and before the folder gets its name. */
  beforeCommit?: () => Promise<void>;
}

interface Caller {
  identity: string;
  service: KnowledgeService;
  /** Whether the same key or name is still known. */
  stillKnown: () => Promise<boolean>;
}

/** With a key always its agent; without one `--fuer` says whose rights count. */
async function openCaller({ vault, fuer, key, agentService }: LesestandInput): Promise<Caller> {
  const stateDir = join(vault, ".bloommd");
  const registry = () => readAgentsFile(nodeStateFiles(stateDir)).catch((error: unknown) => {
    throw new LesestandError("rechte_unlesbar", error instanceof Error ? error.message : String(error));
  });
  if (key !== undefined) {
    if (fuer !== undefined) throw new LesestandError("fuer_mit_schluessel", `Mit ${AGENT_KEY_ENV} gilt der Agent des Schlüssels; --fuer ist nicht erlaubt.`);
    // An empty key is a wrong key, never the call without a key.
    const identify = () => resolveVaultIdentity(stateDir, key.trim() ? key : "?", "Agent");
    const first = await identify();
    if (first.kind !== "agent") {
      await registry();
      throw new LesestandError("schluessel_ungueltig", `${AGENT_KEY_ENV} gehört zu keinem Agenten dieses Vaults (leer, falsch oder ersetzt).`);
    }
    return { identity: first.agent, service: await agentService(vault, key), stillKnown: async () => (await identify()).agent === first.agent };
  }
  if (!fuer?.trim()) throw new LesestandError("fuer_fehlt", `Ohne ${AGENT_KEY_ENV} ist --fuer <agent> Pflicht.`);
  const name = fuer.normalize("NFC").trim();
  const find = async () => (await registry()).agents.find((agent) => foldName(agent.name) === foldName(name));
  const identity = (await find())?.name ?? name;
  // The same store and log as with a key; the tool name in the log says that the owner read for this agent.
  const inner = new VaultKnowledgeStore(vault);
  const acting = async (): Promise<VaultIdentity> => ({ agent: identity, kind: "agent", rights: await agentRightsByName(stateDir, name) });
  const guard = new GuardedVaultStore(inner, acting, new AccessAudit(nodeStateFiles(stateDir)));
  const service = new KnowledgeService(guard, identity, { identity: acting, audit: (area, action, decision) => guard.record(area, action, decision) });
  return { identity, service, stillKnown: async () => (await registry(), true) };
}

/** True when `path` is `folder` or lies in it. Case and Unicode form are ignored, so it rather refuses too much. */
function within(folder: string, path: string): boolean {
  const rest = relative(foldName(folder), foldName(path));
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** The real path of a folder that need not exist yet: the nearest existing parent resolved, the rest appended. */
async function realTarget(path: string): Promise<string> {
  if (await lstat(path).catch(() => null)) return realpath(path);
  return join(await realTarget(dirname(path)), relative(dirname(path), path));
}

/** A new or empty folder outside the vault. Returns the absolute path and, if it exists, its mode. */
async function checkTarget(ordner: string, vault: string): Promise<{ target: string; mode?: number }> {
  const invalid = (why: string) => new LesestandError("ordner_ungueltig", `Zielordner ${ordner}: ${why} Nichts wurde geschrieben.`);
  if (ordner.split(/[\\/]/).includes("..")) throw invalid("„..“ ist nicht erlaubt.");
  const target = resolve(ordner);
  const info = await lstat(target).catch(() => null);
  if (info?.isSymbolicLink()) throw invalid("Er ist eine Verknüpfung.");
  if (info && !info.isDirectory()) throw invalid("Er ist kein Ordner.");
  // The new folder takes over this mode, so the owner must be able to fill it. Windows has no such bits.
  if (info && process.platform !== "win32" && (info.mode & 0o700) !== 0o700) throw invalid("Dem Besitzer fehlt Lesen, Schreiben oder Betreten.");
  const real = await realTarget(target).catch(() => {
    throw invalid("Der Pfad führt ins Leere.");
  });
  const realVault = await realpath(vault);
  if (within(realVault, real) || within(real, realVault) || within(vault, target) || within(target, vault)) throw invalid("Er darf nicht im Vault liegen und den Vault nicht enthalten.");
  if (info && (await readdir(target)).length > 0) throw new LesestandError("ordner_nicht_leer", `Der Ordner ${ordner} ist nicht leer; nichts wurde geschrieben.`);
  return { target, mode: info ? info.mode & 0o7777 : undefined };
}

const collision = (path: string) => new LesestandError("pfad_kollision", `Zwei Karten unterscheiden sich nur in Groß/Klein oder Unicode-Form (${path}). Nichts wurde geschrieben.`);

export function assertDistinctPaths(paths: readonly string[]): void {
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(foldName(path))) throw collision(path);
    seen.add(foldName(path));
  }
}

/** The unfiltered list of the vault; it must be complete, or a hidden map could stay named in a card. Messages name no path. */
async function allMaps(vault: string, files: VaultFileAccess | undefined) {
  const listed = await new VaultKnowledgeStore(vault, undefined, files).listComplete().catch((error: unknown) => {
    throw new LesestandError("vault_nicht_lesbar", `Der Vault ließ sich nicht vollständig auflisten (${(error as NodeJS.ErrnoException).code ?? "Lesefehler"}). Nichts wurde geschrieben.`);
  });
  if (listed.truncated) throw new LesestandError("vault_zu_gross", "Der Vault hat mehr Karten, als aufgelistet werden. Nichts wurde geschrieben.");
  if (listed.unloaded) throw new LesestandError("ordner_nicht_verfuegbar", "Ein Ordner des Vaults ließ sich nicht laden (nur beim Sync-Dienst). Nichts wurde geschrieben.");
  return listed.entries;
}

const changed = () => new LesestandError("rechte_geaendert", "Rechte oder Schlüssel wurden während des Laufs entzogen. Nichts wurde geschrieben.");

/** The folder next to the target; `path` is set once it exists. */
interface Staging {
  path?: string;
}

/** Writes everything into `staging` and returns what the run needs to finish. */
async function prepare(input: LesestandInput, options: LesestandOptions, vault: string, staging: Staging) {
  const caller = await openCaller({ ...input, vault });
  const { target, mode } = await checkTarget(input.ordner, vault);
  const { service } = caller;

  // Rights and clock are taken once; every path they opened is asked again before the folder gets its name.
  const boundary = await service.readBoundary(options.now);
  const opened = new Set<string>();
  const canRead = (path: string) => {
    const allowed = boundary.canRead(path);
    if (allowed) opened.add(path);
    return allowed;
  };

  const all = await allMaps(vault, options.files);
  const mask = hiddenMasker({ canRead, all: all.map((entry) => entry.path) });
  // Listed through the guarded store, so the access log has the same lines as any other read.
  const entries = await service.store.list();
  const ausgelassen: Partial<Record<LesestandExclusion | "nicht_verfuegbar", number>> = {};
  const omit = (reason: LesestandExclusion | "nicht_verfuegbar") => void (ausgelassen[reason] = (ausgelassen[reason] ?? 0) + 1);
  const cards: Array<{ text: string; entry: Record<string, unknown> & { pfad: string } }> = [];
  for (const { path, area, title, available } of entries) {
    if (foldName(area.split("/")[0]!) === FROZEN_AREA || !canRead(path)) continue;
    if (available === false) {
      omit("nicht_verfuegbar");
      continue;
    }
    const document = await service.store.read(path).catch(async () => {
      // Taken away since the boundary: then the path is no longer the caller's to know.
      if (!(await caller.stillKnown()) || !(await service.readBoundary()).canRead(path)) throw changed();
      throw new LesestandError("karte_nicht_lesbar", `${path} konnte nicht gelesen werden. Nichts wurde geschrieben.`);
    });
    // The store never lists links; a map that became one since then leads elsewhere and stays out.
    if (document.path !== path) continue;
    const reason = lesestandExclusion(document.markdown, boundary.now);
    if (reason) {
      omit(reason);
      continue;
    }
    if (foldName(path.split("/")[0]!) === LESESTAND_LIST) throw new LesestandError("name_reserviert", `${path}: Der Name ${LESESTAND_LIST} ist der Liste vorbehalten; benenne den Bereich um. Nichts wurde geschrieben.`);
    let text: string;
    let shown: ReturnType<typeof readKnowledgeFrontmatter>;
    try {
      text = mask(document.markdown, path);
      // Free text for the list comes from the masked card, so it names no hidden map either.
      shown = readKnowledgeFrontmatter(text);
    } catch {
      throw new LesestandError("karte_nicht_ersetzbar", `${path}: Verweise ließen sich nicht sicher ersetzen. Nichts wurde geschrieben.`);
    }
    const { freigegeben_von, freigegeben_am } = readKnowledgeRelease(text);
    const { review_by, stale_after } = readKnowledgeFrontmatter(document.markdown);
    cards.push({
      text,
      entry: {
        pfad: path,
        titel: shown.title ?? (outlineMarkdown(text).title || title),
        version: document.version,
        hash: contentRevision(document.markdown),
        dateiHash: `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`,
        freigegeben_von,
        freigegeben_am,
        review_by: review_by ?? stale_after,
        verified: shown.verified,
      },
    });
  }
  cards.sort((a, b) => (a.entry.pfad < b.entry.pfad ? -1 : a.entry.pfad > b.entry.pfad ? 1 : 0));
  assertDistinctPaths(cards.map((card) => card.entry.pfad));

  const write = options.write ?? ((path: string, data: string) => writeFile(path, data, { encoding: "utf8", flag: "wx" }));
  await mkdir(dirname(target), { recursive: true });
  const folder = join(dirname(target), `.lesestand-${randomUUID()}`);
  await mkdir(folder, { mode: 0o700 });
  staging.path = folder;
  for (const { text, entry } of cards) {
    await mkdir(dirname(join(folder, entry.pfad)), { recursive: true });
    await write(join(folder, entry.pfad), text).catch((error: unknown) => {
      throw (error as NodeJS.ErrnoException).code === "EEXIST" ? collision(entry.pfad) : error;
    });
  }
  // The list comes last.
  await write(join(folder, LESESTAND_LIST), `${JSON.stringify({ erzeugt_am: boundary.now.toISOString(), identitaet: caller.identity, karten: cards.map((card) => card.entry), ausgelassen }, null, 2)}\n`);
  return { caller, opened, target, mode, ergebnis: { identitaet: caller.identity, karten: cards.length, ausgelassen } };
}

/** Every failure reaches the caller with a code. `atLog`: all was prepared, so what failed at the end of the scope is the log. */
function asFailure(error: unknown, ordner: string, atLog: boolean): LesestandError {
  if (error instanceof LesestandError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  if (atLog) return new LesestandError("protokoll_fehlgeschlagen", `Das Zugriffsprotokoll ließ sich nicht schreiben (${detail}). Nichts wurde geschrieben.`);
  return new LesestandError("schreiben_fehlgeschlagen", `Der Ordner ${ordner} wurde nicht geschrieben (${detail}).`);
}

/** Removes the neighbour folder, also with a narrow mode. If that fails, the failure says so and stays what it was. */
async function discard(folder: string, failure: LesestandError): Promise<void> {
  await chmod(folder, 0o700)
    .then(() => rm(folder, { recursive: true, force: true }))
    .catch((error: NodeJS.ErrnoException) => {
      failure.message += ` Der Ordner ${folder} ließ sich nicht entfernen (${error.code ?? error.message}); er darf gelöscht werden.`;
    });
}

export async function exportLesestand(input: LesestandInput, options: LesestandOptions = {}) {
  const vault = resolve(input.vault);
  if (!(await stat(vault).catch(() => null))?.isDirectory()) throw new LesestandError("vault_fehlt", `Vault ${input.vault} ist kein Ordner.`);
  const staging: Staging = {};
  let prepared = false;
  let logged = false;
  try {
    // The access log is written when this scope ends, before the folder gets its name.
    const { caller, opened, target, mode, ergebnis } = await accessScope(input.key === undefined ? "agent lesestand --fuer (Owner)" : "agent lesestand", async () => {
      const result = await prepare(input, options, vault, staging);
      prepared = true;
      return result;
    });
    logged = true;
    await options.beforeCommit?.();
    const after = await caller.service.readBoundary();
    if (!(await caller.stillKnown()) || ![...opened].every((path) => after.canRead(path))) throw changed();
    // An existing folder keeps its mode; a new one stays private.
    if (mode !== undefined) await chmod(staging.path!, mode);
    // Windows cannot rename onto a folder; elsewhere the rename replaces the empty folder in one step.
    if (mode !== undefined && process.platform === "win32") await rmdir(target);
    await rename(staging.path!, target);
    return { ok: true as const, ordner: target, ...ergebnis };
  } catch (error) {
    const failure = asFailure(error, input.ordner, prepared && !logged);
    if (staging.path) await discard(staging.path, failure);
    throw failure;
  }
}
