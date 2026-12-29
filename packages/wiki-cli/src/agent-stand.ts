/**
 * `bloommd agent stand …` and `bloommd agent context --stand` (#1299): a frozen set of maps ("Stand")
 * that agents read instead of the newest text; a replacement for lock files in Git.
 *
 * A stand is a manifest (name, who and when, per map the path and the content hash as `contentRevision`
 * computes it) plus a verbatim Markdown copy of every map. Both live in the area `Staende/<name>/`
 * of the vault or cloud workspace and are written through `KnowledgeStore`, so the vault and the cloud
 * share one code path. Local vaults have no revisions, which is why the stand holds the content and
 * not a reference. The exported bundle is the same layout in a folder, so `import` just reads it again.
 *
 * Rights: `anlegen`, `zuruecksetzen` and `import` are the owner's (a person: a vault without
 * `BLOOMMD_AGENT_KEY`, a cloud token without limits); an agent gets `nur_owner` and nothing is written.
 * Everything that reads (`liste`, `zeigen`, `vergleich`, `export`, `context`) shows an agent only the
 * maps its read boundary allows at the path they had; the number of hidden maps is reported, never
 * their path.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { contentRevision } from "@bloommd/core";
import { parseFrontmatter, patchFrontmatterBlock, stringifyFrontmatter } from "@bloommd/core/frontmatter";
import { mergeWikiIndex, WIKI_BUNDLE_VERSION } from "@bloommd/core/wiki";
import type { KnowledgeService } from "./knowledge-service";
import { safeSegment, safeVaultPath, type KnowledgeStore } from "./knowledge-store";

export const STAND_AREA = "Staende";
export const STAND_FORMAT = "bloommd-stand";
export const STAND_OKF_VERSION = "0.2";
const MANIFEST_TITLE = "Stand-Manifest";
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const EXPORT_MANIFEST = "stand.json";
const EXPORT_CARDS = "karten";

export const STAND_COMMANDS = ["anlegen", "liste", "zeigen", "vergleich", "zuruecksetzen", "export", "import"] as const;

/** A refusal with a machine-readable code; the CLI prints `{ ok: false, code, fehler }` and exits 1. */
export class StandError extends Error {
  constructor(readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface StandCard {
  /** The path the map had when the stand was made (the one an agent knows it by). */
  pfad: string;
  /** `contentRevision` of the map text; the copy must still have it. */
  hash: string;
  /** Where the copy lives in the store (vault) or in the bundle folder (export). */
  kopie: string;
  /** Export only: the OKF page needs a `type`; the export added `type: karte` to the copy (`neuerKopf`: there was no front matter at all). `import` takes it out again. */
  ergaenzt?: { type: string; neuerKopf: boolean };
  /** Export only: the original text, when adding the type could not be undone line by line. */
  ursprung?: string;
}

export interface StandManifest {
  format: typeof STAND_FORMAT;
  okf_version: typeof STAND_OKF_VERSION;
  name: string;
  angelegt_am: string;
  angelegt_von: string;
  karten: StandCard[];
}

export interface StandContext {
  /** The caller: guarded for an agent (rights, access log), plain for the owner. */
  service: KnowledgeService;
  /** Where the stand files live. For a vault agent this is the plain store: the stand area is not the agent's to read directly. */
  store: KnowledgeStore;
  /** A person (vault without agent key, unrestricted cloud token), not an agent. */
  owner: boolean;
  now?: () => Date;
}

export const isStandName = (name: string): boolean => NAME_RE.test(name);

function assertName(name: string | undefined): string {
  if (!name || !NAME_RE.test(name)) throw new StandError("ungueltiger_name", `Stand-Name „${name ?? ""}“ ist nicht erlaubt: Buchstaben, Ziffern, Punkt, Unterstrich und Minus, höchstens 64 Zeichen, nicht mit Zeichensetzung beginnen (z. B. skills-agent-x-v3).`);
  return name;
}

function requireOwner(context: StandContext, command: string): void {
  if (!context.owner) throw new StandError("nur_owner", `agent stand ${command} darf nur der Owner (ein Mensch, kein Agentenschlüssel). Es wurde nichts geschrieben.`);
}

const manifestTitle = (name: string) => `${MANIFEST_TITLE}: ${name}`;
const fold = (value: string) => value.toLowerCase();

/** The manifest as a Markdown map: OKF front matter and the card list as a JSON block (read back without guessing). */
export function manifestMarkdown(manifest: StandManifest): string {
  const body = ["", `# ${manifestTitle(manifest.name)}`, "", `${manifest.karten.length} Karten, festgeschrieben am ${manifest.angelegt_am} von ${manifest.angelegt_von}.`, "", "```json", JSON.stringify(manifest, null, 2), "```", ""].join("\n");
  return stringifyFrontmatter(body, { type: "stand", okf_version: STAND_OKF_VERSION, title: manifestTitle(manifest.name) });
}

export function parseManifest(markdown: string): StandManifest {
  const { content } = parseFrontmatter(markdown);
  const block = /```json\n([\s\S]*?)\n```/.exec(content)?.[1];
  return parseManifestJson(block);
}

/** The manifest from its JSON text (the block of a stored manifest, or `stand.json` of a bundle). */
export function parseManifestJson(json: string | undefined): StandManifest {
  let manifest: Partial<StandManifest> | undefined;
  try {
    manifest = json ? (JSON.parse(json) as Partial<StandManifest>) : undefined;
  } catch {
    manifest = undefined;
  }
  if (!manifest || manifest.format !== STAND_FORMAT || typeof manifest.name !== "string" || !Array.isArray(manifest.karten)) {
    throw new StandError("manifest_ungueltig", "Das Manifest des Stands ist nicht lesbar.");
  }
  const karten = manifest.karten.filter((card): card is StandCard => typeof card?.pfad === "string" && typeof card.hash === "string" && typeof card.kopie === "string");
  if (karten.length !== manifest.karten.length) throw new StandError("manifest_ungueltig", "Das Manifest des Stands hat unvollständige Karteneinträge.");
  return { format: STAND_FORMAT, okf_version: STAND_OKF_VERSION, name: manifest.name, angelegt_am: String(manifest.angelegt_am ?? ""), angelegt_von: String(manifest.angelegt_von ?? ""), karten };
}

interface StoredStand {
  manifest: StandManifest;
  manifestPath: string;
}

async function storedStands(context: StandContext): Promise<StoredStand[]> {
  // The listing knows file names, not the H1 (vault: the file name is the title; cloud: the file name carries the area): the manifest is read to see what it is.
  const entries = (await context.store.list()).filter((entry) => entry.title.includes(MANIFEST_TITLE) && (entry.area === STAND_AREA || entry.area.startsWith(`${STAND_AREA}/`) || entry.area.startsWith(`${STAND_AREA} `)));
  const stands: StoredStand[] = [];
  for (const entry of entries) {
    try {
      stands.push({ manifest: parseManifest((await context.store.read(entry.path)).markdown), manifestPath: entry.path });
    } catch {
      // A foreign or damaged file in the stand area is not a stand.
    }
  }
  return stands.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
}

async function findStand(context: StandContext, name: string): Promise<StoredStand> {
  assertName(name);
  const found = (await storedStands(context)).find((stand) => fold(stand.manifest.name) === fold(name));
  if (!found) throw new StandError("stand_unbekannt", `Es gibt keinen Stand „${name}“.`);
  return found;
}

/** The stand with its readable cards and their frozen text; a copy that no longer matches its hash is an error, never silently shown. */
async function loadStand(context: StandContext, name: string): Promise<{ manifest: StandManifest; cards: Array<StandCard & { inhalt: string }>; ausgeblendet: number }> {
  const { manifest } = await findStand(context, name);
  const boundary = await context.service.readBoundary();
  const readable = manifest.karten.filter((card) => boundary.canRead(card.pfad));
  const cards: Array<StandCard & { inhalt: string }> = [];
  for (const card of readable) {
    const inhalt = (await context.store.read(card.kopie).catch(() => null))?.markdown;
    if (inhalt === undefined || contentRevision(inhalt) !== card.hash) throw new StandError("stand_beschaedigt", `Die Kopie der Karte ${card.pfad} im Stand „${manifest.name}“ fehlt oder passt nicht zum Hash. Der Stand wird nicht geliefert.`, { name: manifest.name, pfad: card.pfad });
    cards.push({ ...card, inhalt });
  }
  return { manifest, cards, ausgeblendet: manifest.karten.length - readable.length };
}

/** Writes a new stand (manifest and copies) into the store; shared by `anlegen` and `import`. */
async function storeStand(context: StandContext, name: string, cards: Array<{ pfad: string; markdown: string; hash: string }>, origin: { angelegt_am: string; angelegt_von: string }): Promise<StandManifest> {
  if ((await storedStands(context)).some((stand) => fold(stand.manifest.name) === fold(name))) throw new StandError("stand_existiert", `Es gibt schon einen Stand „${name}“. Ein Stand wird nie überschrieben; nimm einen neuen Namen (z. B. mit der nächsten Versionsnummer).`);
  const area = `${STAND_AREA}/${name}`;
  const karten: StandCard[] = [];
  const written: string[] = [];
  const copies: Array<{ path: string; markdown: string }> = [];
  for (const card of cards) {
    const base = safeSegment(card.pfad.replace(/^.*[\\/]/, "").replace(/\.md$/i, "")) || "Karte";
    const taken = new Set(copies.map((copy) => copy.path));
    let path = await context.store.freePath(area, base);
    for (let index = 2; taken.has(path); index += 1) path = await context.store.freePath(area, `${base} ${index}`);
    copies.push({ path, markdown: card.markdown });
    karten.push({ pfad: card.pfad, hash: card.hash, kopie: path });
  }
  const manifest: StandManifest = { format: STAND_FORMAT, okf_version: STAND_OKF_VERSION, name, ...origin, karten };
  const manifestPath = await context.store.freePath(area, MANIFEST_TITLE);
  try {
    // Copies first, manifest last: a stand exists only once its manifest does.
    for (const copy of copies) {
      const result = await context.store.write(copy.path, copy.markdown, null, { tool: "bloommd_stand", reason: `Stand ${name}` });
      if (result.proposalId) throw new StandError("nur_vorschlag", "Der Server hat die Kopie nur als Vorschlag angenommen; der Stand wurde nicht angelegt.");
      written.push(result.path);
      // The cloud may give another name when one is taken: the manifest must name the stored one.
      karten[written.length - 1]!.kopie = result.storedPath ?? result.path;
    }
    const result = await context.store.write(manifestPath, manifestMarkdown(manifest), null, { tool: "bloommd_stand", reason: `Stand ${name}` });
    if (result.proposalId) throw new StandError("nur_vorschlag", "Der Server hat das Manifest nur als Vorschlag angenommen; der Stand wurde nicht angelegt.");
  } catch (error) {
    // Half-written copies are not an invisible stand, but they would clutter the area: remove what this call wrote (vault).
    for (const path of written) await context.store.remove?.(path).catch(() => undefined);
    throw error;
  }
  return manifest;
}

const nowIso = (context: StandContext) => (context.now?.() ?? new Date()).toISOString();

/** `anlegen <name> <karte…>` (owner). */
export async function createStand(context: StandContext, name: string, paths: string[]) {
  requireOwner(context, "anlegen");
  assertName(name);
  if (paths.length === 0) throw new StandError("keine_karten", "agent stand anlegen braucht mindestens eine Karte.");
  const cards: Array<{ pfad: string; markdown: string; hash: string }> = [];
  const missing: string[] = [];
  for (const path of paths) {
    const document = await context.service.store.read(path).catch(() => null);
    if (!document) missing.push(path);
    else if (!cards.some((card) => card.pfad === document.path)) cards.push({ pfad: document.path, markdown: document.markdown, hash: contentRevision(document.markdown) });
  }
  if (missing.length > 0) throw new StandError("karte_fehlt", `Karte nicht gefunden: ${missing.join(", ")}. Es wurde nichts geschrieben.`, { karten: missing });
  const manifest = await storeStand(context, name, cards, { angelegt_am: nowIso(context), angelegt_von: context.service.agent });
  await context.service.ledger.log({ event: "stand-angelegt", tool: "bloommd_stand", name, karten: manifest.karten.length });
  return { ok: true as const, name: manifest.name, angelegt_am: manifest.angelegt_am, angelegt_von: manifest.angelegt_von, karten: manifest.karten.map(({ pfad, hash }) => ({ pfad, hash })) };
}

/** `liste`: the stands with the number of cards the caller may read. */
export async function listStands(context: StandContext) {
  const boundary = await context.service.readBoundary();
  const stands = (await storedStands(context)).map(({ manifest }) => ({ name: manifest.name, angelegt_am: manifest.angelegt_am, angelegt_von: manifest.angelegt_von, karten: manifest.karten.filter((card) => boundary.canRead(card.pfad)).length }));
  return { ok: true as const, staende: stands };
}

/** `zeigen <name>`: manifest data per readable card; `inhalt` adds the frozen text. */
export async function showStand(context: StandContext, name: string, options: { inhalt?: boolean } = {}) {
  const { manifest, cards, ausgeblendet } = await loadStand(context, name);
  return {
    ok: true as const,
    name: manifest.name,
    angelegt_am: manifest.angelegt_am,
    angelegt_von: manifest.angelegt_von,
    karten: cards.map((card) => ({ pfad: card.pfad, hash: card.hash, ...(options.inhalt ? { inhalt: card.inhalt } : {}) })),
    ...(ausgeblendet > 0 ? { ausgeblendet } : {}),
  };
}

/** `agent context --stand <name>`: exactly the frozen texts, whatever the maps say today. */
export async function standContent(context: StandContext, name: string) {
  const { manifest, cards, ausgeblendet } = await loadStand(context, name);
  return { ok: true as const, stand: manifest.name, angelegt_am: manifest.angelegt_am, karten: cards.map((card) => ({ pfad: card.pfad, hash: card.hash, inhalt: card.inhalt })), ...(ausgeblendet > 0 ? { ausgeblendet } : {}) };
}

export type StandChange = { pfad: string; status: "neu" | "entfernt" | "geaendert" | "gleich"; alt?: string; neu?: string };

/** `vergleich <a> <b>`: per map new (only in b), removed (only in a), changed (old and new hash) or equal. */
export async function compareStands(context: StandContext, a: string, b: string) {
  const [left, right] = [await loadStand(context, a), await loadStand(context, b)];
  const before = new Map(left.cards.map((card) => [card.pfad, card.hash]));
  const after = new Map(right.cards.map((card) => [card.pfad, card.hash]));
  const changes: StandChange[] = [];
  for (const pfad of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const alt = before.get(pfad);
    const neu = after.get(pfad);
    if (alt === undefined) changes.push({ pfad, status: "neu", neu });
    else if (neu === undefined) changes.push({ pfad, status: "entfernt", alt });
    else if (alt !== neu) changes.push({ pfad, status: "geaendert", alt, neu });
    else changes.push({ pfad, status: "gleich", alt, neu });
  }
  const count = (status: StandChange["status"]) => changes.filter((change) => change.status === status).length;
  return { ok: true as const, von: left.manifest.name, nach: right.manifest.name, zusammenfassung: { neu: count("neu"), entfernt: count("entfernt"), geaendert: count("geaendert"), gleich: count("gleich") }, karten: changes, ...(left.ausgeblendet + right.ausgeblendet > 0 ? { ausgeblendet: left.ausgeblendet + right.ausgeblendet } : {}) };
}

/**
 * `zuruecksetzen <name>` (owner): writes the stand's texts back as the current ones. An ordinary change with
 * history (`changeId` for `agent undo`); maps that are gone are created again, maps that already have the
 * stand's text stay untouched.
 */
export async function resetToStand(context: StandContext, name: string) {
  requireOwner(context, "zuruecksetzen");
  const { manifest, cards } = await loadStand(context, name);
  const { store, service } = context;
  const changes: Array<{ pfad: string; aktion: "angelegt" | "zurueckgesetzt"; changeId?: string; version?: string }> = [];
  const unchanged: string[] = [];
  for (const card of cards) {
    const current = await store.read(card.pfad).catch(() => null);
    if (current && contentRevision(current.markdown) === card.hash) {
      unchanged.push(card.pfad);
      continue;
    }
    const meta = { tool: "bloommd_stand_reset", reason: `Zurückgesetzt auf Stand ${manifest.name}`, source: `stand:${manifest.name}` };
    const beforeChangedAt = current ? (await store.fileTimes?.(card.pfad))?.changedAt : undefined;
    const written = await store.write(card.pfad, card.inhalt, current ? current.version : null, meta);
    // Cloud: the server's change log holds the change. Vault: the ledger keeps the old text for `agent undo`.
    const changeId = written.changeId ?? (await service.ledger.remember({ origin: "agent", tool: meta.tool, path: card.pfad, before: current?.markdown ?? null, afterVersion: written.version, reason: meta.reason, source: meta.source }));
    await service.ledger.log({ event: "written", tool: meta.tool, path: card.pfad, changeId, version: written.version, fileChangedAt: written.fileChangedAt, beforeVersion: current?.version ?? null, beforeChangedAt, summary: `Stand ${manifest.name}: ${current ? "zurückgesetzt" : "wieder angelegt"}` });
    changes.push({ pfad: card.pfad, aktion: current ? "zurueckgesetzt" : "angelegt", changeId, version: written.version });
  }
  return { ok: true as const, name: manifest.name, geschrieben: changes, unveraendert: unchanged };
}

const pageTitle = (pfad: string) => safeSegment(pfad.replace(/^.*[\\/]/, "").replace(/\.md$/i, "")) || "Karte";
const exportFile = (index: number, card: StandCard) => `${EXPORT_CARDS}/${String(index + 1).padStart(3, "0")}-${pageTitle(card.pfad)}.md`;

const OKF_CARD_TYPE = "karte";

/** The text of a card as an OKF page: every page needs a non-empty `type`. A card without one gets `type: karte` appended to its front matter, nothing else changes. */
export function asOkfPage(markdown: string): { text: string; ergaenzt?: StandCard["ergaenzt"]; ursprung?: string } {
  const parsed = parseFrontmatter(markdown);
  if (typeof parsed.data.type === "string" && parsed.data.type.trim()) return { text: markdown };
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const neuerKopf = !/^---\r?\n/.test(markdown);
  let text = markdown;
  try {
    text = `${patchFrontmatterBlock(markdown, [["type", OKF_CARD_TYPE]], eol)}${parsed.content}`;
  } catch {
    return { text: markdown, ursprung: markdown };
  }
  const ergaenzt = { type: OKF_CARD_TYPE, neuerKopf };
  const type = parseFrontmatter(text).data.type;
  // Only an exactly reversible change is written as it is; anything else keeps the original next to it.
  if (type !== OKF_CARD_TYPE) return { text: markdown, ursprung: markdown };
  return restoreCard(text, ergaenzt) === markdown ? { text, ergaenzt } : { text, ergaenzt, ursprung: markdown };
}

/** Takes the `type` line the export added out of a page again; the result is the card as it was in the stand. */
export function restoreCard(text: string, ergaenzt: NonNullable<StandCard["ergaenzt"]>): string {
  const line = `type: ${ergaenzt.type}`;
  if (ergaenzt.neuerKopf) {
    const match = /^---(\r?\n)type: [^\r\n]*\r?\n---\r?\n/.exec(text);
    return match ? text.slice(match[0].length) : text;
  }
  const lines = text.split("\n");
  if (!/^---\r?$/.test(lines[0] ?? "")) return text;
  const close = lines.findIndex((entry, index) => index > 0 && /^---\r?$/.test(entry));
  if (close < 2 || lines[close - 1]!.replace(/\r$/, "") !== line) return text;
  lines.splice(close - 1, 1);
  return lines.join("\n");
}

/** `export <name> <ordner>`: an OKF v0.2 bundle: `index.md` (page list), `log.md`, `stand.json` (the manifest) and `karten/` with the pages. An existing folder must be empty. */
export async function exportStand(context: StandContext, name: string, folder: string) {
  const { manifest, cards, ausgeblendet } = await loadStand(context, name);
  const root = resolve(folder);
  const existing = await readdir(root).catch(() => null);
  if (existing && existing.length > 0) throw new StandError("ordner_nicht_leer", `Der Ordner ${folder} ist nicht leer; nichts wurde exportiert.`);
  const pages = cards.map((card) => ({ card, page: asOkfPage(card.inhalt) }));
  const karten: StandCard[] = pages.map(({ card, page }, index) => ({ pfad: card.pfad, hash: card.hash, kopie: exportFile(index, card), ...(page.ergaenzt ? { ergaenzt: page.ergaenzt } : {}), ...(page.ursprung ? { ursprung: page.ursprung } : {}) }));
  const bundle: StandManifest = { ...manifest, karten };
  await mkdir(join(root, EXPORT_CARDS), { recursive: true });
  for (const [index, { page }] of pages.entries()) await writeFile(join(root, karten[index]!.kopie), page.text, "utf8");
  const links = karten.map((card) => `- [${pageTitle(card.pfad)}](./${card.kopie})`);
  await writeFile(join(root, "index.md"), mergeWikiIndex(null, links, { title: `Stand ${manifest.name}` }), "utf8");
  await writeFile(join(root, "log.md"), stringifyFrontmatter(`# Wiki log\n\n- ${manifest.angelegt_am}: Stand ${manifest.name} festgeschrieben (${manifest.angelegt_von}).\n`, { type: "log", okf_version: WIKI_BUNDLE_VERSION }), "utf8");
  await writeFile(join(root, EXPORT_MANIFEST), `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
  return { ok: true as const, name: manifest.name, ordner: root, karten: karten.length, ...(ausgeblendet > 0 ? { ausgeblendet } : {}) };
}

/** `import <ordner>` (owner): reads such a folder back as a stand with the same name, manifest data and hashes. */
export async function importStand(context: StandContext, folder: string) {
  requireOwner(context, "import");
  const root = resolve(folder);
  const manifestText = await readFile(join(root, EXPORT_MANIFEST), "utf8").catch(() => null);
  if (manifestText === null) throw new StandError("bundle_ungueltig", `${folder} enthält kein ${EXPORT_MANIFEST}: kein Stand-Bundle.`);
  const manifest = parseManifestJson(manifestText);
  assertName(manifest.name);
  const cards: Array<{ pfad: string; markdown: string; hash: string }> = [];
  for (const card of manifest.karten) {
    // The copy path comes from a file somebody handed over: only inside the bundle folder.
    let relative: string;
    try {
      relative = safeVaultPath(card.kopie);
      safeVaultPath(card.pfad);
    } catch {
      throw new StandError("bundle_ungueltig", `Ungültiger Pfad im Manifest: ${card.kopie}. Nichts wurde importiert.`);
    }
    const markdown = await readFile(join(root, relative), "utf8").catch(() => null);
    if (markdown === null || !(await stat(join(root, relative)).then((info) => info.isFile(), () => false))) throw new StandError("bundle_ungueltig", `Die Kopie ${card.kopie} fehlt im Bundle. Nichts wurde importiert.`);
    // The export added `type: karte` to cards without a type (OKF needs one); the stand keeps the card as it was.
    const original = card.ursprung ?? (card.ergaenzt ? restoreCard(markdown, card.ergaenzt) : markdown);
    if (contentRevision(original) !== card.hash) throw new StandError("hash_stimmt_nicht", `Die Kopie von ${card.pfad} passt nicht zum Hash im Manifest. Nichts wurde importiert.`, { pfad: card.pfad });
    cards.push({ pfad: card.pfad, markdown: original, hash: card.hash });
  }
  const stored = await storeStand(context, manifest.name, cards, { angelegt_am: manifest.angelegt_am, angelegt_von: manifest.angelegt_von });
  await context.service.ledger.log({ event: "stand-importiert", tool: "bloommd_stand", name: stored.name, karten: stored.karten.length });
  return { ok: true as const, name: stored.name, angelegt_am: stored.angelegt_am, angelegt_von: stored.angelegt_von, karten: stored.karten.map(({ pfad, hash }) => ({ pfad, hash })) };
}
