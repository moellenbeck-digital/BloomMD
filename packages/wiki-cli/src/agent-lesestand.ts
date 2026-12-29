/**
 * `agent lesestand <vault> <ordner>` (#1474): all released and valid cards of one identity as a folder with a list
 * (`lesestand.json`). The folder is built next to the target and renamed at the end, so it is complete or not there.
 */
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { contentRevision } from "@bloommd/core";
import { foldName } from "@bloommd/core/agent-ledger";
import { readKnowledgeFrontmatter, outlineMarkdown } from "@bloommd/core/knowledge";
import { lesestandExclusion, type LesestandExclusion } from "@bloommd/core/knowledge-lesestand";
import { readKnowledgeRelease } from "@bloommd/core/knowledge-release";
import { maskHiddenLinks } from "./agent-context";
import { KnowledgeService } from "./knowledge-service";
import { nodeStateFiles, VaultKnowledgeStore } from "./knowledge-store";
import { AGENT_KEY_ENV, readAgentsFile, resolveVaultIdentity } from "./vault-agents";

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
  const service = new KnowledgeService(new VaultKnowledgeStore(vault), "Owner (CLI)").forAgent(name);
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

/** A new or empty folder outside the vault. Returns the absolute path and whether it exists. */
async function checkTarget(ordner: string, vault: string): Promise<{ target: string; exists: boolean }> {
  const invalid = (why: string) => new LesestandError("ordner_ungueltig", `Zielordner ${ordner}: ${why} Nichts wurde geschrieben.`);
  if (ordner.split(/[\\/]/).includes("..")) throw invalid("„..“ ist nicht erlaubt.");
  const target = resolve(ordner);
  const info = await lstat(target).catch(() => null);
  if (info?.isSymbolicLink()) throw invalid("Er ist eine Verknüpfung.");
  if (info && !info.isDirectory()) throw invalid("Er ist kein Ordner.");
  const real = await realTarget(target).catch(() => {
    throw invalid("Der Pfad führt ins Leere.");
  });
  const realVault = await realpath(vault);
  if (within(realVault, real) || within(real, realVault) || within(vault, target) || within(target, vault)) throw invalid("Er darf nicht im Vault liegen und den Vault nicht enthalten.");
  if (info && (await readdir(target)).length > 0) throw new LesestandError("ordner_nicht_leer", `Der Ordner ${ordner} ist nicht leer; nichts wurde geschrieben.`);
  return { target, exists: info !== null };
}

const collision = (path: string) => new LesestandError("pfad_kollision", `Zwei Karten unterscheiden sich nur in Groß/Klein oder Unicode-Form (${path}). Nichts wurde geschrieben.`);

export function assertDistinctPaths(paths: readonly string[]): void {
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(foldName(path))) throw collision(path);
    seen.add(foldName(path));
  }
}

export async function exportLesestand(input: LesestandInput, options: LesestandOptions = {}) {
  const vault = resolve(input.vault);
  if (!(await stat(vault).catch(() => null))?.isDirectory()) throw new LesestandError("vault_fehlt", `Vault ${input.vault} ist kein Ordner.`);
  const caller = await openCaller({ ...input, vault });
  const { target, exists } = await checkTarget(input.ordner, vault);
  const { service } = caller;

  // Rights and clock are taken once; every path they opened is asked again before the folder gets its name.
  const boundary = await service.readBoundary(options.now);
  const opened = new Set<string>();
  const canRead = (path: string) => {
    const allowed = boundary.canRead(path);
    if (allowed) opened.add(path);
    return allowed;
  };

  const entries = await service.store.list();
  const visible = new Set(entries.map((entry) => entry.path));
  const ausgelassen: Partial<Record<LesestandExclusion | "nicht_verfuegbar", number>> = {};
  const omit = (reason: LesestandExclusion | "nicht_verfuegbar") => void (ausgelassen[reason] = (ausgelassen[reason] ?? 0) + 1);
  const cards: Array<{ text: string; entry: Record<string, unknown> & { pfad: string } }> = [];
  for (const { path, area, title, available } of entries) {
    if (foldName(area.split("/")[0]!) === FROZEN_AREA || !canRead(path)) continue;
    if (available === false) {
      omit("nicht_verfuegbar");
      continue;
    }
    const document = await service.store.read(path).catch((error: unknown) => {
      throw new LesestandError("karte_nicht_lesbar", `${path} konnte nicht gelesen werden (${error instanceof Error ? error.message : String(error)}).`);
    });
    // The store never lists links; a map that became one since then leads elsewhere and stays out.
    if (document.path !== path) continue;
    const reason = lesestandExclusion(document.markdown, boundary.now);
    if (reason) {
      omit(reason);
      continue;
    }
    const text = maskHiddenLinks(document.markdown, path, { canRead, visible });
    // Free text for the list comes from the masked card, so it names no hidden map either.
    const shown = readKnowledgeFrontmatter(text);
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
  const staging = join(dirname(target), `.lesestand-${randomUUID()}`);
  try {
    await mkdir(dirname(target), { recursive: true });
    await mkdir(staging);
    for (const { text, entry } of cards) {
      await mkdir(dirname(join(staging, entry.pfad)), { recursive: true });
      await write(join(staging, entry.pfad), text).catch((error: unknown) => {
        throw (error as NodeJS.ErrnoException).code === "EEXIST" ? collision(entry.pfad) : error;
      });
    }
    // The list comes last.
    await write(join(staging, LESESTAND_LIST), `${JSON.stringify({ erzeugt_am: boundary.now.toISOString(), identitaet: caller.identity, karten: cards.map((card) => card.entry), ausgelassen }, null, 2)}\n`);
    await options.beforeCommit?.();
    const after = await service.readBoundary();
    if (!(await caller.stillKnown()) || ![...opened].every((path) => after.canRead(path))) throw new LesestandError("rechte_geaendert", "Rechte oder Schlüssel wurden während des Laufs entzogen. Nichts wurde geschrieben.");
    // Windows cannot rename onto a folder; elsewhere the rename replaces the empty folder in one step.
    if (exists && process.platform === "win32") await rmdir(target);
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    if (error instanceof LesestandError) throw error;
    throw new LesestandError("schreiben_fehlgeschlagen", `Der Ordner ${input.ordner} wurde nicht geschrieben (${error instanceof Error ? error.message : String(error)}).`);
  }
  return { ok: true as const, ordner: target, identitaet: caller.identity, karten: cards.length, ausgelassen };
}
