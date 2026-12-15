/**
 * Ticket #528 — `updatedAt`: Folgebefunde (Stempel-Lücken, App-Vorschläge, Abgleich ohne Basis). Alle Fälle tragen @t528.
 *
 * Kriterien des Tickets:
 *  K1 Knoten ohne Metadatum, aber mit `bloommd:meta=` als Text im Titel: Beim Anlegen und Ändern bekommt er den heutigen Tag
 *     als `updatedAt`, der Titel bleibt unverändert.
 *  K2 Freigabe eines App-Vorschlags: die geänderten Knoten tragen den Freigabetag; eine neue Map aus einem Vorschlag ist
 *     durchgehend gestempelt. Gegenprobe: ein Agenten-Vorschlag behält den Tag des Vorschlags.
 *  K3 Offline-Abgleich mit `base: null` meldet einen Konflikt, statt Text und Datum ungefragt zu mischen oder zu überschreiben.
 *  K4 Offline-Abgleich ohne Textkonflikt: die neue Textfassung behält ihren eigenen Tag, nicht den einer Metadaten-Änderung.
 *  K5 `bloommd_stale` nimmt `days` = 3650 an und lehnt 3651 ab (CLI und MCP).
 *  K6 Umbenennen behält ein Metadatum mit rohem `-->`; ein geändertes `citation` an einem einfachen Topic wird gespeichert.
 *  K7 Doku `agent-wissen*.md` nennt für App-Vorschläge den Freigabetag, nicht mehr pauschal „Tag des Vorschlags“.
 *
 * Seit #559/#560 schreibt der Speicherweg keine `bloommd:id=`-Kommentare mehr (`docs/markdown-identitaet.md`): ältere IDs sind
 * nur im ersten Aufruf auflösbar, danach leitet der Parser sie aus Text und Struktur ab. Die Fälle, die nach einem Schreibvorgang
 * die Datei lesen (K1, K2 Gegenprobe, K6), ordnen Stempel deshalb über den Titel zu (`stampsByTitle`) und legen für jeden weiteren
 * Schreibvorgang mit Alt-ID eine frische Map an. Nachführung #760/#785–#787.
 *
 * Keine Klickoberfläche, kein Server: K1, K2, K5, K6 laufen über die Agenten-CLI/MCP (`bloommd-wiki agent …`) gegen einen
 * Temp-Vault, K3, K4 über `planOfflineMerge` (Core, Yjs) in einem Bun-Skript, K7 über die Markdown-Quellen der Doku
 * (Muster `wiki-proposals-t533-cli.spec.ts`). Jeder Fall legt seine Daten selbst an und entfernt sie danach; die Spec läuft
 * ohne `PLAYWRIGHT_BASE_URL`.
 *
 * Nicht geprüft: die gerenderte Doku-Seite (die Marketing-App liefert sie unter /docs aus; K7 prüft die Quellen), der Sync-Server
 * und die Obsidian-Mirror-Integration (braucht `rsync`, läuft in der CI).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const REPO_ROOT = path.resolve(path.dirname(WIKI_CLI), "../../..");
const CORE_DIR = path.join(REPO_ROOT, "packages/core/src");
const CORE_MODULES = path.join(REPO_ROOT, "packages/core/node_modules");
/** Heutiger Tag, lokal wie `localIsoDay` des Cores. */
const TODAY = new Date().toLocaleDateString("sv-SE");
const OLD = "2026-01-15";
const meta = (json: string) => `<!-- bloommd:meta=${json} -->`;

function cli(args: string[], input?: string): { code: number; stdout: string; stderr: string } {
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env: process.env, timeout: 60_000, input });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

/** Temp-Vault mit Bereich „Arbeit“ und den angegebenen Maps; `access` setzt die Agenten-Rechte. `dir` räumt der Aufrufer weg. */
function vault(access: "write" | "propose", maps: Record<string, string>): { dir: string; v: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t528-"));
  const v = path.join(dir, "vault");
  mkdirSync(path.join(v, "Arbeit"), { recursive: true });
  for (const [name, content] of Object.entries(maps)) writeFileSync(path.join(v, "Arbeit", name), content);
  const setup = cli(["agent", "setup", v, "--access", access]);
  expect(setup.code, setup.stdout + setup.stderr).toBe(0);
  return { dir, v };
}

const read = (v: string, name: string): string => readFileSync(path.join(v, "Arbeit", name), "utf8");
const updateNode = (v: string, name: string, id: string, patch: object) => {
  const result = cli(["agent", "update-node", v, `Arbeit/${name}`, id, "--patch", JSON.stringify(patch)]);
  expect(result.code, result.stdout + result.stderr).toBe(0);
  return result;
};

/** `updatedAt` je Knoten-ID aus dem Markdown (Kommentar `bloommd:id=…` gefolgt von `bloommd:meta={…}` in derselben Zeile). */
function stamps(markdown: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const line of markdown.split("\n")) {
    const id = /bloommd:id=([A-Za-z0-9_-]+) -->/.exec(line)?.[1];
    if (!id || !/^#{1,6}\s/.test(line)) continue;
    const raw = /<!-- bloommd:meta=(.*) -->\s*$/.exec(line)?.[1];
    out[id] = raw ? (JSON.parse(raw) as { updatedAt?: string }).updatedAt : undefined;
  }
  return out;
}

/** `updatedAt` je Überschrift-Titel aus dem Markdown (ohne Knoten-ID-Kommentare; Titel darf selbst „bloommd:meta=“ enthalten). */
function stampsByTitle(markdown: string): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const line of markdown.split("\n")) {
    const match = /^#{1,6}\s+(.*?)(?:\s*<!-- bloommd:meta=(.*) -->)?\s*$/.exec(line);
    if (!match) continue;
    out[match[1]!] = match[2] ? (JSON.parse(match[2]) as { updatedAt?: string }).updatedAt : undefined;
  }
  return out;
}

/** Führt ein Bun-Skript mit Zugriff auf Core und Yjs aus; es druckt als letzte Zeile ein JSON. */
function runScript<T>(body: string): T {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t528-script-"));
  try {
    // `yjs` muss dieselbe Instanz sein, die der Core lädt: node_modules des Cores per Symlink einhängen.
    symlinkSync(CORE_MODULES, path.join(dir, "node_modules"), "dir");
    const file = path.join(dir, "run.ts");
    const imports = [
      `import * as Y from "yjs";`,
      `import { parseFile } from ${JSON.stringify(path.join(CORE_DIR, "parser"))};`,
      `import { documentToYDoc, yDocToDocument } from ${JSON.stringify(path.join(CORE_DIR, "yjs-bridge"))};`,
      `import { yRenameNode, yUpdateNodeMetadata } from ${JSON.stringify(path.join(CORE_DIR, "yjs-operations"))};`,
      `import { yUpdateContentDiff } from ${JSON.stringify(path.join(CORE_DIR, "yjs-content-sync"))};`,
      `import { applyKnowledgeNodesToYDoc } from ${JSON.stringify(path.join(CORE_DIR, "knowledge-yjs"))};`,
      `import { listConflictCopies, planOfflineMerge } from ${JSON.stringify(path.join(CORE_DIR, "offline-conflict"))};`,
      `import { flattenHeadings, parseHeadingTree, renameHeading } from ${JSON.stringify(path.join(CORE_DIR, "obsidian-markdown"))};`,
    ];
    writeFileSync(file, `${imports.join("\n")}\n${body}\n`);
    const result = spawnSync("bun", [file], { encoding: "utf8", timeout: 60_000 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout.trim().split("\n").pop() as string) as T;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OFFLINE_MD = `---
title: Offline
id: offline-1
created: 2026-11-20
updated: 2026-11-20
---

# Wurzel <!-- bloommd:id=root -->

## Alpha <!-- bloommd:id=alpha -->

## Beta <!-- bloommd:id=beta -->

## Gamma <!-- bloommd:id=gamma -->
`;

/** Gemeinsamer Kopf der Offline-Skripte: Raum, Replik, Abgleich. */
const OFFLINE_PRELUDE = `
const MARKDOWN = ${JSON.stringify(OFFLINE_MD)};
const replica = (server) => { const d = new Y.Doc(); Y.applyUpdate(d, Y.encodeStateAsUpdate(server)); return d; };
const AT = Date.UTC(2026, 10, 20, 16, 25);
const snap = (doc, id) => { const n = yDocToDocument(doc).nodes.get(id); return n ? { title: n.title, content: n.content, updatedAt: n.metadata?.updatedAt, status: n.metadata?.status } : null; };
`;

test.describe("@t528 updatedAt: Folgebefunde (CLI, Core-Abgleich und Doku, ohne Server)", () => {
  test("@t528 @t760 K1 Titel mit „bloommd:meta=“ als Text: beim Ändern und Anlegen gestempelt, Titel unverändert", () => {
    const TITLE = "Notiz über bloommd:meta= im Text";
    const NEW_TITLE = "Neu mit bloommd:meta= im Titel";
    const plain = `# Plan <!-- bloommd:id=root01 -->\n\n## ${TITLE} <!-- bloommd:id=titel01 -->\n\nAlt.\n`;
    const titles = (markdown: string) => runScript<string[]>(`console.log(JSON.stringify(flattenHeadings(parseHeadingTree(${JSON.stringify(markdown)})).map((n) => n.title)));`);
    // Ändern (Alt-ID gilt nur im ersten Aufruf, daher je Vorgang eine frische Map)
    const changed = vault("write", { "Plan.md": plain });
    try {
      updateNode(changed.v, "Plan.md", "titel01", { content: "Neu." });
      const written = read(changed.v, "Plan.md");
      expect(stampsByTitle(written)[TITLE], "geänderter Knoten").toBe(TODAY);
      expect(written).toContain(`## ${TITLE} ${meta(`{"kind":"topic","updatedAt":"${TODAY}"}`)}`);
      expect(stampsByTitle(written).Plan, "Wurzel bleibt unberührt").toBeUndefined();
      expect(written, "keine Knoten-ID-Kommentare mehr (#559)").not.toContain("bloommd:id=");
      // Der Titel ist beim erneuten Lesen derselbe.
      expect(titles(written)).toContain(TITLE);
    } finally {
      rmSync(changed.dir, { recursive: true, force: true });
    }
    // Anlegen: neuer Knoten, dessen Titel den Text enthält
    const created = vault("write", { "Plan.md": plain });
    try {
      const result = updateNode(created.v, "Plan.md", "root01", { children: [{ title: NEW_TITLE }] });
      expect((JSON.parse(result.stdout) as { created: string[] }).created, "ein neuer Knoten").toHaveLength(1);
      const written = read(created.v, "Plan.md");
      expect(stampsByTitle(written)[NEW_TITLE], "neuer Knoten").toBe(TODAY);
      expect(written).toContain(`## ${NEW_TITLE} ${meta(`{"kind":"topic","updatedAt":"${TODAY}"}`)}`);
      expect(written.match(/<!-- bloommd:meta=/g), "genau ein Metadatum (nur der neue Knoten), der Titeltext wird nicht als Metadatum gelesen").toHaveLength(1);
      expect(written, "keine Knoten-ID-Kommentare mehr (#559)").not.toContain("bloommd:id=");
      expect(titles(written)).toEqual(expect.arrayContaining([TITLE, NEW_TITLE]));
    } finally {
      rmSync(created.dir, { recursive: true, force: true });
    }
  });

  const BASE_MAP = [
    "# Plan <!-- bloommd:id=root01 -->",
    "",
    `## Alt <!-- bloommd:id=a1 --> ${meta(`{"kind":"topic","updatedAt":"2026-08-01"}`)}`,
    "",
    `## Stichtag <!-- bloommd:id=s1 --> ${meta(`{"kind":"topic","updatedAt":"2026-09-10"}`)}`,
    "",
  ].join("\n");

  /** Schreibt einen Vorschlag und liefert den Pfad seiner Datei; der Vorschlag entsteht im Propose-Modus über die CLI. */
  function propose(v: string): string {
    updateNode(v, "Plan.md", "a1", { title: "Alt umbenannt" });
    const dirProposals = path.join(v, ".bloommd", "proposals");
    const files = readdirSync(dirProposals);
    expect(files).toHaveLength(1);
    return path.join(dirProposals, files[0]!);
  }
  const approve = (v: string, file: string) => {
    const id = path.basename(file, ".json");
    const result = cli(["agent", "approve", v, id, "--reviewer", "Owner"]);
    expect(result.code, result.stdout + result.stderr).toBe(0);
  };

  test("@t528 K2 App-Vorschlag ohne Stempel: geänderter Knoten trägt den Freigabetag, die anderen behalten ihren", () => {
    const { dir, v } = vault("propose", { "Plan.md": BASE_MAP });
    try {
      const file = propose(v);
      // So sieht eine Änderung der App aus: neuer Titel, kein Stempel am Knoten.
      const proposal = JSON.parse(readFileSync(file, "utf8")) as { markdown: string };
      proposal.markdown = BASE_MAP.replace(`## Alt <!-- bloommd:id=a1 --> ${meta(`{"kind":"topic","updatedAt":"2026-08-01"}`)}`, "## Alt neu <!-- bloommd:id=a1 -->");
      expect(stamps(proposal.markdown).a1, "Vorbedingung: der Vorschlag trägt keinen Stempel").toBeUndefined();
      writeFileSync(file, JSON.stringify(proposal));
      approve(v, file);
      const written = read(v, "Plan.md");
      expect(written).toContain("## Alt neu <!-- bloommd:id=a1 -->");
      expect(stamps(written)).toEqual({ root01: undefined, a1: TODAY, s1: "2026-09-10" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t528 K2 Vorschlag für eine neue Map aus der App: durchgehend gestempelt", () => {
    const { dir, v } = vault("propose", { "Plan.md": BASE_MAP });
    try {
      const file = propose(v);
      const proposal = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      proposal.baseVersion = null;
      proposal.path = "Arbeit/Neu.md";
      proposal.markdown = "# Neu <!-- bloommd:id=root02 -->\n\n## Eins <!-- bloommd:id=n1 -->\n\n### Zwei <!-- bloommd:id=n2 -->\n\n## Drei <!-- bloommd:id=n3 -->\n";
      writeFileSync(file, JSON.stringify(proposal));
      approve(v, file);
      const written = read(v, "Neu.md");
      const result = stamps(written);
      expect(Object.keys(result).sort()).toEqual(["n1", "n2", "n3", "root02"]);
      for (const [id, day] of Object.entries(result)) expect(day, `Knoten ${id}`).toBe(TODAY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t528 @t760 K2 Gegenprobe: Agenten-Vorschlag mit Stempel behält den Tag des Vorschlags, auch bei später Freigabe", () => {
    const { dir, v } = vault("propose", { "Plan.md": BASE_MAP });
    try {
      const file = propose(v);
      const proposal = JSON.parse(readFileSync(file, "utf8")) as { markdown: string };
      // Der Vorschlag trägt (seit #559) keine Knoten-ID-Kommentare; der umbenannte Knoten wird über seinen Titel gefunden.
      expect(stampsByTitle(proposal.markdown)["Alt umbenannt"], "Vorbedingung: Agent stempelt im Vorschlag").toBe(TODAY);
      proposal.markdown = proposal.markdown.replace(`"updatedAt":"${TODAY}"`, `"updatedAt":"2026-10-01"`);
      writeFileSync(file, JSON.stringify(proposal));
      approve(v, file);
      expect(stampsByTitle(read(v, "Plan.md"))).toEqual({ Plan: undefined, "Alt umbenannt": "2026-10-01", Stichtag: "2026-09-10" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t528 K3 Abgleich ohne Basis (base: null): abweichender Knoten ist ein Konflikt, nichts wird gemischt", () => {
    const result = runScript<{
      conflictIds: string[];
      alpha: { title: string };
      copies: { originalId: string; title: string }[];
      newOnly: { conflicts: number; hasDelta: boolean };
      beta: { content: string; updatedAt?: string };
      betaCopy: { content: string; updatedAt?: string };
    }>(`${OFFLINE_PRELUDE}
// Fall 1: Raum und Gerät ändern denselben Knoten, das Gerät kennt keine Basis.
const server = documentToYDoc(parseFile("offline.md", MARKDOWN));
const a = replica(server);
yRenameNode(a, "alpha", "Alpha-A");
const plan = planOfflineMerge(server, { base: null, local: Y.encodeStateAsUpdate(a), device: "Gerät A", at: AT });
const conflictIds = plan.conflicts.map((c) => c.nodeId);
plan.commit();
const doc = yDocToDocument(server);
const copies = listConflictCopies(doc).map((c) => ({ originalId: c.originalId, title: c.title }));
// Fall 2: Gegenprobe, das Gerät bringt nur einen neuen Knoten.
const s2 = documentToYDoc(parseFile("offline.md", MARKDOWN));
const c2 = replica(s2);
const { yAddNode } = await import(${JSON.stringify(path.join(CORE_DIR, "yjs-operations"))});
yAddNode(c2, "root", "Delta");
const p2 = planOfflineMerge(s2, { base: null, local: Y.encodeStateAsUpdate(c2), device: "Gerät C", at: AT });
p2.commit();
const newOnly = { conflicts: p2.conflicts.length, hasDelta: [...yDocToDocument(s2).nodes.values()].some((n) => n.title === "Delta") };
// Fall 3: Text und Datum bleiben zusammen, im Knoten und in der Kopie.
const s3 = documentToYDoc(parseFile("offline.md", MARKDOWN));
yUpdateNodeMetadata(s3, "beta", { kind: "topic", updatedAt: "2026-11-01" });
yUpdateContentDiff(s3, "beta", "", "Stand des Raums");
const c3 = replica(s3);
yUpdateContentDiff(c3, "beta", "Stand des Raums", "Stand des Geräts");
yUpdateNodeMetadata(c3, "beta", { kind: "topic", updatedAt: "2026-11-15" });
planOfflineMerge(s3, { base: null, local: Y.encodeStateAsUpdate(c3), device: "Gerät A", at: AT }).commit();
const d3 = yDocToDocument(s3);
const betaN = d3.nodes.get("beta");
const copy = listConflictCopies(d3)[0];
console.log(JSON.stringify({
  conflictIds, alpha: { title: doc.nodes.get("alpha").title }, copies, newOnly,
  beta: { content: betaN.content, updatedAt: betaN.metadata?.updatedAt },
  betaCopy: { content: copy.content, updatedAt: d3.nodes.get(copy.id).metadata?.updatedAt },
}));`);
    expect(result.conflictIds, "Konflikt gemeldet").toEqual(["alpha"]);
    expect(result.alpha.title, "Fassung des Geräts bleibt im Knoten").toBe("Alpha-A");
    expect(result.copies, "Fassung des Raums als Kopie, nicht verworfen").toMatchObject([{ originalId: "alpha", title: expect.stringContaining("Alpha") }]);
    expect(result.newOnly, "Gegenprobe: nur neue Knoten sind kein Konflikt").toEqual({ conflicts: 0, hasDelta: true });
    expect(result.beta, "Text und Datum des Geräts zusammen").toEqual({ content: "Stand des Geräts", updatedAt: "2026-11-15" });
    expect(result.betaCopy, "Text und Datum des Raums zusammen in der Kopie").toEqual({ content: "Stand des Raums", updatedAt: "2026-11-01" });
  });

  test("@t528 K4 Offline ohne Textkonflikt: die neue Textfassung übernimmt nicht den Tag einer Metadaten-Änderung", () => {
    const result = runScript<{ conflictCopies: number; content: string; updatedAt?: string; status?: string }>(`${OFFLINE_PRELUDE}
const STAMPED = MARKDOWN.replace("<!-- bloommd:id=alpha -->", '<!-- bloommd:id=alpha --> <!-- bloommd:meta={"kind":"task","status":"open","updatedAt":"${OLD}"} -->');
const server = documentToYDoc(parseFile("offline.md", STAMPED));
const base = Y.encodeStateAsUpdate(server);
const client = replica(server);
// Raum: ein Agent ändert nur den Status (Tag 2026-11-20). Gerät: eine Person ändert offline nur den Text.
applyKnowledgeNodesToYDoc(server, [{ id: "alpha", status: "done" }], "2026-11-20");
yUpdateContentDiff(client, "alpha", "", "Offline.");
const plan = planOfflineMerge(server, { base, local: Y.encodeStateAsUpdate(client), device: "Gerät A", at: AT });
plan.commit();
const doc = yDocToDocument(server);
const n = doc.nodes.get("alpha");
console.log(JSON.stringify({ conflictCopies: listConflictCopies(doc).length, content: n.content, updatedAt: n.metadata?.updatedAt, status: n.metadata?.status }));`);
    expect(result.conflictCopies, "kein Textkonflikt").toBe(0);
    expect(result.content).toBe("Offline.");
    expect(result.status, "Metadaten-Änderung des Raums bleibt").toBe("done");
    expect(result.updatedAt, "Tag gehört zur neuen Textfassung, nicht zur Status-Änderung vom 20.11.").toBe(OLD);
  });

  test("@t528 K5 bloommd_stale: days 3650 angenommen, 3651 abgelehnt (CLI und MCP)", () => {
    const { dir, v } = vault("write", { "Plan.md": BASE_MAP });
    try {
      const ok = cli(["agent", "stale", v, "--days", "3650"]);
      expect(ok.code, ok.stdout + ok.stderr).toBe(0);
      const refused = cli(["agent", "stale", v, "--days", "3651"]);
      expect(refused.code).not.toBe(0);
      expect(refused.stdout + refused.stderr).toContain("days must be an integer from 0 to 3650");

      const call = (days: number) => {
        const lines = [
          { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t528", version: "1" } } },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bloommd_stale", arguments: { days, target: "vault" } } },
        ].map((line) => JSON.stringify(line)).join("\n");
        const run = spawnSync("bun", [WIKI_CLI, "agent", "mcp", "--vault", v], { encoding: "utf8", input: `${lines}\n`, timeout: 30_000 });
        const answer = run.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { id?: number; result?: { isError?: boolean; content: { text: string }[] } }).find((m) => m.id === 2);
        expect(answer, run.stdout + run.stderr).toBeDefined();
        return answer!.result!;
      };
      const accepted = call(3650);
      expect(accepted.isError ?? false, accepted.content[0]?.text).toBe(false);
      const rejected = call(3651);
      expect(rejected.isError).toBe(true);
      expect(rejected.content[0]!.text).toContain("days must be an integer from 0 to 3650");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("@t528 @t760 K6 Umbenennen behält ein Metadatum mit rohem „-->“; geändertes citation an einfachem Topic wird gespeichert", () => {
    const raw = `{"kind":"topic","note":"Notiz","citation":"a --> b","updatedAt":"${OLD}"}`;
    const withArrow = `# Plan <!-- bloommd:id=root01 -->\n\n## Alt <!-- bloommd:id=pfeil01 --> ${meta(raw)}\n\n## Einfach <!-- bloommd:id=einf01 -->\n`;
    // Über das Agent-Tool (CLI); Alt-IDs gelten nur im ersten Aufruf, daher je Vorgang eine frische Map
    const rename = vault("write", { "Plan.md": withArrow });
    try {
      updateNode(rename.v, "Plan.md", "pfeil01", { title: "Neu" });
      const renamed = read(rename.v, "Plan.md");
      expect(renamed).toContain("## Neu <!-- bloommd:meta=");
      expect(renamed, "keine Knoten-ID-Kommentare mehr (#559)").not.toContain("bloommd:id=");
      const metaOfNode = JSON.parse(/## Neu <!-- bloommd:meta=(.*) -->\n/.exec(renamed)![1]!) as Record<string, string>;
      expect(metaOfNode).toMatchObject({ note: "Notiz", citation: "a --> b", updatedAt: TODAY });
    } finally {
      rmSync(rename.dir, { recursive: true, force: true });
    }
    // Über die Umbenennung der Obsidian-Schicht (renameHeading), roh
    const direct = runScript<string>(`console.log(JSON.stringify(renameHeading(${JSON.stringify(withArrow)}, "pfeil01", "Neu")));`);
    expect(direct).toContain(`## Neu <!-- bloommd:id=pfeil01 --> ${meta(raw)}`);

    // citation an einfachem Topic
    const citation = vault("write", { "Plan.md": withArrow });
    try {
      const first = updateNode(citation.v, "Plan.md", "einf01", { citation: "Protokoll 4.12." });
      let written = read(citation.v, "Plan.md");
      expect(written).toContain('"citation":"Protokoll 4.12."');
      const reread = runScript<{ title: string; metadata?: Record<string, string> }[]>(`console.log(JSON.stringify(flattenHeadings(parseHeadingTree(${JSON.stringify(written)})).map((n) => ({ title: n.title, metadata: n.metadata }))));`);
      expect(reread.find((n) => n.title === "Einfach")!.metadata).toEqual({ kind: "topic", citation: "Protokoll 4.12.", updatedAt: TODAY });
      // Die Datei trägt keine Alt-ID mehr; der zweite Aufruf nimmt die abgeleitete ID aus der Antwort des ersten.
      const derived = (JSON.parse(first.stdout) as { ids: Record<string, string> }).ids.einf01;
      expect(derived, "Antwort nennt die abgeleitete ID").toBeTruthy();
      updateNode(citation.v, "Plan.md", derived!, { citation: "Neu." });
      written = read(citation.v, "Plan.md");
      expect(written).toContain('"citation":"Neu."');
      expect(written).not.toContain("Protokoll 4.12.");
    } finally {
      rmSync(citation.dir, { recursive: true, force: true });
    }
  });

  test("@t528 K7 Doku agent-wissen (de/en): App-Vorschläge bekommen den Freigabetag, nicht pauschal den des Vorschlags", () => {
    const docs = path.join(REPO_ROOT, "apps/marketing/content/docs");
    const de = readFileSync(path.join(docs, "agent-wissen.md"), "utf8");
    const en = readFileSync(path.join(docs, "agent-wissen-en.md"), "utf8");
    const flat = (text: string) => text.replace(/\s+/g, " ");
    // Das alte Pauschal-Versprechen steht nirgends mehr.
    expect(flat(de)).not.toContain("Bei einem Vorschlag ist es der Tag des Vorschlags");
    expect(flat(en)).not.toMatch(/For a proposal it is the day of the proposal/i);
    // Neu: Unterscheidung Agenten-Vorschlag / App-Vorschlag mit Freigabetag.
    expect(flat(de)).toMatch(/\*\*App-Vorschlag\*\*[^.]*\.? ?[^.]*Tag der Freigabe/);
    expect(flat(de)).toMatch(/\*\*Agenten-Vorschlag\*\*[^.]*Tag des Vorschlags/);
    expect(flat(en)).toMatch(/\*\*app proposal\*\*[^.]*\.? ?[^.]*(day of the approval|approval day)/i);
    expect(flat(en)).toMatch(/\*\*agent proposal\*\*[^.]*day of the proposal/i);
  });
});
