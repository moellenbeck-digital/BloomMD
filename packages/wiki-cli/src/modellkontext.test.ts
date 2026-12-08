/**
 * Ticket #685 — Aufzeichnung des Modellkontexts in der Testumgebung: Schalter, Sperre in Produktion, nur Temp-Vault,
 * Dateimodus 0600, kein Schlüssel in der Datei, MCP und Agenten-CLI als Aufzeichnungsstellen.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentCli } from "./agent-cli";
import { knowledgeServerOptions } from "./knowledge-mcp";
import { MODELLKONTEXT_ENV, istProduktion, pruefeSchalter, vergesseHinweise, zeichneAuf, type ModellkontextEintrag } from "./modellkontext";
import { AGENT_KEY_ENV } from "./vault-agents";
import { agentVaultService } from "./agent-cli";

const WORT = "Quarkstrudel";
const map = (title: string, body: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## ${body} <!-- bloommd:id=n01 -->\n\nText ${body}\n`;

const gemerkt: Record<string, string | undefined> = {};
const SCHALTER = [MODELLKONTEXT_ENV, AGENT_KEY_ENV, "NODE_ENV", "BLOOMMD_DEPLOYMENT"];
beforeEach(() => {
  for (const name of SCHALTER) gemerkt[name] = process.env[name];
  for (const name of SCHALTER.filter((entry) => entry !== "NODE_ENV")) delete process.env[name];
  vergesseHinweise();
});
afterEach(() => {
  for (const name of SCHALTER) {
    if (gemerkt[name] === undefined) delete process.env[name];
    else process.env[name] = gemerkt[name];
  }
});

/** Ein Temp-Vault mit einer lesbaren Learnings-Karte und einem Agenten mit Schlüssel. */
async function vault(): Promise<{ root: string; key: string; temp: string; datei: string }> {
  const temp = await mkdtemp(join(tmpdir(), "bloommd-modellkontext-"));
  const root = join(temp, "vault");
  await mkdir(join(root, "Learnings/team"), { recursive: true });
  await writeFile(join(root, "Learnings/team/Plan.md"), map("Plan", WORT), "utf8");
  const out: string[] = [];
  const original = console.log;
  console.log = (...values: unknown[]) => void out.push(values.join(" "));
  try {
    await runAgentCli(["setup", root, "--agent", "AG-T", "--access", "read"], "x");
  } finally {
    console.log = original;
  }
  return { root, key: (JSON.parse(out.join("\n")) as { schluessel: string }).schluessel, temp, datei: join(temp, "kontext.jsonl") };
}

const zeilen = async (datei: string): Promise<ModellkontextEintrag[]> => (await readFile(datei, "utf8")).split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile) as ModellkontextEintrag);

describe("Schalter (#685)", () => {
  test("ohne Variable: aus, nichts angelegt, kein Hinweis", async () => {
    const { root, key, datei, temp } = await vault();
    const hinweise: string[] = [];
    expect(await pruefeSchalter({}, root)).toEqual({ aktiv: false, grund: "aus" });
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: {}, stderr: (text) => hinweise.push(text) })).toBe(false);
    expect(existsSync(datei)).toBe(false);
    expect(hinweise).toEqual([]);
    await rm(temp, { recursive: true, force: true });
  });

  test("Variable gesetzt plus NODE_ENV=production: keine Datei, Hinweis auf stderr", async () => {
    const { root, key, datei, temp } = await vault();
    const hinweise: string[] = [];
    const env = { [MODELLKONTEXT_ENV]: datei, NODE_ENV: "production" } as NodeJS.ProcessEnv;
    expect(istProduktion(env)).toBe(true);
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env, stderr: (text) => hinweise.push(text) })).toBe(false);
    expect(existsSync(datei)).toBe(false);
    expect(hinweise.join("")).toContain("in Produktion");
    // Ein Hinweis je Prozess genügt.
    await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env, stderr: (text) => hinweise.push(text) });
    expect(hinweise).toHaveLength(1);
    await rm(temp, { recursive: true, force: true });
  });

  test("Prod-Deployment (BLOOMMD_DEPLOYMENT=production) sperrt ebenso, in jeder Schreibweise", async () => {
    const { root, datei, temp } = await vault();
    for (const wert of ["production", "Production", " PRODUCTION "]) {
      const schalter = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei, BLOOMMD_DEPLOYMENT: wert } as NodeJS.ProcessEnv, root);
      expect(schalter).toMatchObject({ aktiv: false, grund: "produktion" });
    }
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei, NODE_ENV: "test" } as NodeJS.ProcessEnv, root)).toEqual({ aktiv: true, datei });
    await rm(temp, { recursive: true, force: true });
  });

  test("nur Temp-Vault: ein Vault außerhalb des Temp-Verzeichnisses wird nicht aufgezeichnet", async () => {
    const { datei, temp } = await vault();
    const schalter = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, "/home/nutzer/vault", temp);
    expect(schalter).toMatchObject({ aktiv: false, grund: "pfad" });
    const fremd = await mkdtemp(join(tmpdir(), "bloommd-fremd-"));
    const ausserhalb = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, fremd, temp);
    expect(ausserhalb).toMatchObject({ aktiv: false, grund: "vault" });
    await rm(fremd, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  });

  test("Zieldatei: absoluter Pfad im Temp-Verzeichnis, kein Symlink", async () => {
    const { root, temp } = await vault();
    for (const ziel of ["kontext.jsonl", "/etc/modellkontext.jsonl", join(temp, "..", "x.jsonl")]) {
      expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: ziel } as NodeJS.ProcessEnv, root, temp), ziel).toMatchObject({ aktiv: false, grund: "pfad" });
    }
    await writeFile(join(temp, "ziel.txt"), "x", "utf8");
    await symlink(join(temp, "ziel.txt"), join(temp, "link.jsonl"));
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: join(temp, "link.jsonl") } as NodeJS.ProcessEnv, root, temp)).toMatchObject({ aktiv: false, grund: "pfad" });
    await rm(temp, { recursive: true, force: true });
  });
});

describe("Aufzeichnung (#685)", () => {
  test("Eintrag: Akteur, Schlüssel-ID (nie der Schlüssel), Werkzeug, Kanal, vollständiger Text; Datei nur für den Besitzer", async () => {
    const { root, key, datei, temp } = await vault();
    const env = { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv;
    const text = JSON.stringify({ hits: [{ snippet: "x".repeat(5000) }] }, null, 2);
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", suche: "Quark", fehler: false, text }, { env, now: () => new Date("2026-12-07T08:00:00Z") })).toBe(true);
    await zeichneAuf({ vaultRoot: root, key, kanal: "agenten-cli", werkzeug: "agent search", fehler: true, text: '{"fehler":"x"}' }, { env });
    const roh = await readFile(datei, "utf8");
    expect(roh).not.toContain(key);
    expect(statSync(datei).mode & 0o777).toBe(0o600);
    const [erste, zweite] = await zeilen(datei);
    expect(erste).toMatchObject({ at: "2026-12-07T08:00:00.000Z", akteur: "AG-T", kanal: "mcp", werkzeug: "bloommd_search", suche: "Quark", fehler: false, ergebnis: text });
    expect(erste!.schluesselId).toMatch(/^[0-9a-f]{12}$/);
    expect(zweite).toMatchObject({ akteur: "AG-T", kanal: "agenten-cli", fehler: true });
    await rm(temp, { recursive: true, force: true });
  });

  test("ein unbekannter Schlüssel steht als „(unbekannter Schlüssel)“, nie mit dem Schlüssel", async () => {
    const { root, datei, temp } = await vault();
    const falsch = "bmk_" + "A".repeat(43);
    await zeichneAuf({ vaultRoot: root, key: falsch, kanal: "mcp", werkzeug: "bloommd_overview", fehler: false, text: "{}" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv });
    const [eintrag] = await zeilen(datei);
    expect(eintrag!.akteur).toBe("(unbekannter Schlüssel)");
    expect(await readFile(datei, "utf8")).not.toContain(falsch);
    await rm(temp, { recursive: true, force: true });
  });

  test("Agenten-CLI: agent search zeichnet die gedruckte Ausgabe auf, ohne Schalter nichts", async () => {
    const { root, key, datei, temp } = await vault();
    const out: string[] = [];
    const original = console.log;
    console.log = (...values: unknown[]) => void out.push(values.join(" "));
    try {
      process.env[AGENT_KEY_ENV] = key;
      expect(await runAgentCli(["search", WORT, "--vault", root], "test")).toBe(0);
      expect(existsSync(datei)).toBe(false);
      process.env[MODELLKONTEXT_ENV] = datei;
      out.length = 0;
      expect(await runAgentCli(["search", WORT, "--vault", root], "test")).toBe(0);
      expect(await runAgentCli(["search", "--vault", root], "test")).not.toBe(0);
    } finally {
      console.log = original;
    }
    const [treffer, fehler] = await zeilen(datei);
    expect(treffer).toMatchObject({ akteur: "AG-T", kanal: "agenten-cli", werkzeug: "agent search", suche: WORT, fehler: false });
    expect(treffer!.ergebnis).toBe(out[0]!);
    expect(treffer!.ergebnis).toContain("Plan.md");
    expect(fehler).toMatchObject({ kanal: "agenten-cli", fehler: true });
    expect(fehler!.ergebnis).toContain("Suchtext fehlt");
    expect(await readFile(datei, "utf8")).not.toContain(key);
    await rm(temp, { recursive: true, force: true });
  });

  test("Agenten-CLI in Produktion: Ausgabe unverändert, keine Datei, Hinweis auf stderr", async () => {
    const { root, key, datei, temp } = await vault();
    const hinweise: string[] = [];
    const schreiben = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((text: string | Uint8Array) => {
      hinweise.push(String(text));
      return true;
    }) as typeof process.stderr.write;
    const out: string[] = [];
    const original = console.log;
    console.log = (...values: unknown[]) => void out.push(values.join(" "));
    try {
      process.env[AGENT_KEY_ENV] = key;
      process.env[MODELLKONTEXT_ENV] = datei;
      process.env.NODE_ENV = "production";
      expect(await runAgentCli(["search", WORT, "--vault", root], "test")).toBe(0);
    } finally {
      process.stderr.write = schreiben;
      console.log = original;
    }
    expect(out.join("")).toContain("Plan.md");
    expect(existsSync(datei)).toBe(false);
    expect(hinweise.join("")).toContain(`${MODELLKONTEXT_ENV} ist gesetzt, wird in Produktion`);
    await rm(temp, { recursive: true, force: true });
  });

  test("MCP: das Werkzeugergebnis (und ein Fehlertext) wird so aufgezeichnet, wie der Agent es bekommt; die Cloud nie", async () => {
    const { root, key, datei, temp } = await vault();
    const env = { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv;
    const service = await agentVaultService(root, "Messlauf", key);
    const optionen = knowledgeServerOptions({ vault: service }, "test", (call) => zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: call.tool, suche: call.query, fehler: call.failed, text: call.text }, { env }));
    const antwort: string[] = [];
    const { handleMcpMessage } = await import("./mcp");
    await handleMcpMessage(optionen, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bloommd_search", arguments: { query: WORT, target: "vault" } } }, (message) => {
      antwort.push((message.result as { content: Array<{ text: string }> }).content[0]!.text);
    });
    await handleMcpMessage(optionen, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bloommd_get_map", arguments: { path: "gibt/es/nicht.md", target: "vault" } } }, () => undefined);
    // Cloud ist hier nicht eingerichtet: der Fehler entsteht, ohne dass etwas aufgezeichnet wird.
    await handleMcpMessage(optionen, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "bloommd_overview", arguments: { target: "cloud" } } }, () => undefined);
    const eintraege = await zeilen(datei);
    expect(eintraege.map((entry) => [entry.werkzeug, entry.kanal, entry.fehler])).toEqual([
      ["bloommd_search", "mcp", false],
      ["bloommd_get_map", "mcp", true],
    ]);
    expect(eintraege[0]!.ergebnis).toBe(antwort[0]!);
    expect(eintraege[0]).toMatchObject({ akteur: "AG-T", suche: WORT });
    expect(await readFile(datei, "utf8")).not.toContain(key);
    await rm(temp, { recursive: true, force: true });
  });

  test("Wettlauf: wird das Ziel zwischen Prüfung und Schreiben ein Symlink, bleibt die fremde Datei unverändert", async () => {
    const { root, key, datei, temp } = await vault();
    const fremd = join(temp, "fremd.txt");
    await writeFile(fremd, "FREMD\n", "utf8");
    await writeFile(datei, "", { mode: 0o600 });
    const hinweise: string[] = [];
    // `now` läuft nach der Prüfung (pruefeSchalter) und vor dem Schreiben: genau das Fenster, in dem ein anderer Nutzer in einem
    // geteilten /tmp das Ziel gegen einen Symlink tauschen könnte.
    const now = () => {
      unlinkSync(datei);
      symlinkSync(fremd, datei);
      return new Date("2026-12-08T08:00:00Z");
    };
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "GEHEIM" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: (text) => hinweise.push(text), now })).toBe(false);
    expect(readFileSync(fremd, "utf8")).toBe("FREMD\n");
    expect(hinweise.join("")).toContain("Aufzeichnung des Modellkontexts fehlgeschlagen");
    await rm(temp, { recursive: true, force: true });
  });

  test("Wettlauf: eine FIFO als Ziel blockiert die Aufzeichnung nicht", async () => {
    const { root, key, datei, temp } = await vault();
    await writeFile(datei, "", { mode: 0o600 });
    const now = () => {
      unlinkSync(datei);
      expect(Bun.spawnSync(["mkfifo", datei]).exitCode).toBe(0);
      return new Date("2026-12-08T08:00:00Z");
    };
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "GEHEIM" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: () => undefined, now })).toBe(false);
    await rm(temp, { recursive: true, force: true });
  }, 5000);

  test("Datei eines anderen Eigentümers: nichts geschrieben, Meldung auf stderr", async () => {
    const { root, key, datei, temp } = await vault();
    await writeFile(datei, "", "utf8");
    await chmod(datei, 0o644);
    const echt = process.getuid!();
    const getuid = spyOn(process, "getuid").mockReturnValue(echt + 1);
    const hinweise: string[] = [];
    try {
      expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "GEHEIM" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: (text) => hinweise.push(text) })).toBe(false);
    } finally {
      getuid.mockRestore();
    }
    expect(await readFile(datei, "utf8")).toBe("");
    expect(statSync(datei).mode & 0o777).toBe(0o644);
    expect(hinweise.join("")).toContain("Aufzeichnung des Modellkontexts fehlgeschlagen");
    await rm(temp, { recursive: true, force: true });
  });

  test("vorhandene Datei mit Modus 0644 hat danach 0600", async () => {
    const { root, key, datei, temp } = await vault();
    await writeFile(datei, "", "utf8");
    await chmod(datei, 0o644);
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv })).toBe(true);
    expect(statSync(datei).mode & 0o777).toBe(0o600);
    expect(await zeilen(datei)).toHaveLength(1);
    await rm(temp, { recursive: true, force: true });
  });

  test("fehlendes Elternverzeichnis wird mit 0700 angelegt, aber erst nach den Sperren", async () => {
    const { root, key, temp } = await vault();
    const ordner = join(temp, "lauf", "neu");
    const datei = join(ordner, "kontext.jsonl");
    const aufruf = { vaultRoot: root, key, kanal: "mcp" as const, werkzeug: "bloommd_search", fehler: false, text: "x" };
    const still = { stderr: () => undefined };
    // Sperre 2 (Produktion) und Sperre 3 (Vault außerhalb des Temp-Verzeichnisses): nichts angelegt.
    expect(await zeichneAuf(aufruf, { ...still, env: { [MODELLKONTEXT_ENV]: datei, NODE_ENV: "production" } as NodeJS.ProcessEnv })).toBe(false);
    const fremd = await mkdtemp(join(tmpdir(), "bloommd-fremd-"));
    expect(await zeichneAuf({ ...aufruf, vaultRoot: fremd }, { ...still, env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, temp })).toBe(false);
    await rm(fremd, { recursive: true, force: true });
    expect(existsSync(join(temp, "lauf"))).toBe(false);
    // Freigegeben: Verzeichnisse mit 0700, Datei mit 0600.
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, root)).toMatchObject({ aktiv: true });
    expect(existsSync(join(temp, "lauf"))).toBe(false);
    expect(await zeichneAuf(aufruf, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv })).toBe(true);
    expect(statSync(join(temp, "lauf")).mode & 0o777).toBe(0o700);
    expect(statSync(ordner).mode & 0o777).toBe(0o700);
    expect(statSync(datei).mode & 0o777).toBe(0o600);
    await rm(temp, { recursive: true, force: true });
  });

  test("ein Pfad außerhalb des Temp-Verzeichnisses legt kein Verzeichnis an", async () => {
    const { root, key, temp } = await vault();
    const fremd = await mkdtemp(join(tmpdir(), "bloommd-fremd-"));
    const datei = join(fremd, "neu", "kontext.jsonl");
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: () => undefined, temp })).toBe(false);
    expect(existsSync(join(fremd, "neu"))).toBe(false);
    await rm(fremd, { recursive: true, force: true });
    await rm(temp, { recursive: true, force: true });
  });

  test("ohne Rückruf bleibt der MCP-Server wie bisher", async () => {
    const { root, key, temp } = await vault();
    const optionen = knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test");
    const wert = (await optionen.call("bloommd_search", { query: WORT, target: "vault" })) as { hits: unknown[] };
    expect(wert.hits.length).toBeGreaterThan(0);
    await rm(temp, { recursive: true, force: true });
  });
});
