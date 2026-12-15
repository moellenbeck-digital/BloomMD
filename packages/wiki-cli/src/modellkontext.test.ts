/**
 * Ticket #685 — Aufzeichnung des Modellkontexts in der Testumgebung: Schalter, Sperre in Produktion, nur Temp-Vault,
 * Dateimodus 0600, kein Schlüssel in der Datei, MCP und Agenten-CLI als Aufzeichnungsstellen.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
/** Temp-Verzeichnisse dieses Tests; afterEach räumt sie auch dann weg, wenn ein Test scheitert. */
const aufzuraeumen: string[] = [];
const merke = (ordner: string): string => {
  aufzuraeumen.push(ordner);
  return ordner;
};
/** Symlinks, FIFOs und getuid gibt es unter Windows nicht (oder nicht so). */
const unterWindows = process.platform === "win32";
afterEach(async () => {
  for (const ordner of aufzuraeumen.splice(0)) await rm(ordner, { recursive: true, force: true });
  for (const name of SCHALTER) {
    if (gemerkt[name] === undefined) delete process.env[name];
    else process.env[name] = gemerkt[name];
  }
});

/** Ein Temp-Vault mit einer lesbaren Learnings-Karte und einem Agenten mit Schlüssel. */
async function vault(): Promise<{ root: string; key: string; temp: string; datei: string }> {
  const temp = merke(await mkdtemp(join(tmpdir(), "bloommd-modellkontext-")));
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
    const { root, key, datei } = await vault();
    const hinweise: string[] = [];
    expect(await pruefeSchalter({}, root)).toEqual({ aktiv: false, grund: "aus" });
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: {}, stderr: (text) => hinweise.push(text) })).toBe(false);
    expect(existsSync(datei)).toBe(false);
    expect(hinweise).toEqual([]);
  });

  test("Variable gesetzt plus NODE_ENV=production: keine Datei, Hinweis auf stderr", async () => {
    const { root, key, datei } = await vault();
    const hinweise: string[] = [];
    const env = { [MODELLKONTEXT_ENV]: datei, NODE_ENV: "production" } as NodeJS.ProcessEnv;
    expect(istProduktion(env)).toBe(true);
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env, stderr: (text) => hinweise.push(text) })).toBe(false);
    expect(existsSync(datei)).toBe(false);
    expect(hinweise.join("")).toContain("in Produktion");
    // Ein Hinweis je Prozess genügt.
    await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env, stderr: (text) => hinweise.push(text) });
    expect(hinweise).toHaveLength(1);
  });

  test("Prod-Deployment (BLOOMMD_DEPLOYMENT=production) sperrt ebenso, in jeder Schreibweise", async () => {
    const { root, datei } = await vault();
    for (const wert of ["production", "Production", " PRODUCTION "]) {
      const schalter = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei, BLOOMMD_DEPLOYMENT: wert } as NodeJS.ProcessEnv, root);
      expect(schalter).toMatchObject({ aktiv: false, grund: "produktion" });
    }
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei, NODE_ENV: "test" } as NodeJS.ProcessEnv, root)).toEqual({ aktiv: true, datei });
  });

  test("nur Temp-Vault: ein Vault außerhalb des Temp-Verzeichnisses wird nicht aufgezeichnet", async () => {
    const { datei, temp } = await vault();
    const schalter = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, "/home/nutzer/vault", temp);
    expect(schalter).toMatchObject({ aktiv: false, grund: "pfad" });
    const fremd = merke(await mkdtemp(join(tmpdir(), "bloommd-fremd-")));
    const ausserhalb = await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, fremd, temp);
    expect(ausserhalb).toMatchObject({ aktiv: false, grund: "vault" });
  });

  test.skipIf(unterWindows)("Zieldatei: absoluter Pfad im Temp-Verzeichnis, kein Symlink", async () => {
    const { root, temp } = await vault();
    for (const ziel of ["kontext.jsonl", "/etc/modellkontext.jsonl", join(temp, "..", "x.jsonl")]) {
      expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: ziel } as NodeJS.ProcessEnv, root, temp), ziel).toMatchObject({ aktiv: false, grund: "pfad" });
    }
    await writeFile(join(temp, "ziel.txt"), "x", "utf8");
    await symlink(join(temp, "ziel.txt"), join(temp, "link.jsonl"));
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: join(temp, "link.jsonl") } as NodeJS.ProcessEnv, root, temp)).toMatchObject({ aktiv: false, grund: "pfad" });
  });
});

describe("Aufzeichnung (#685)", () => {
  test("Eintrag: Akteur, Schlüssel-ID (nie der Schlüssel), Werkzeug, Kanal, vollständiger Text; Datei nur für den Besitzer", async () => {
    const { root, key, datei } = await vault();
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
  });

  test("ein unbekannter Schlüssel steht als „(unbekannter Schlüssel)“, nie mit dem Schlüssel", async () => {
    const { root, datei } = await vault();
    const falsch = "bmk_" + "A".repeat(43);
    await zeichneAuf({ vaultRoot: root, key: falsch, kanal: "mcp", werkzeug: "bloommd_overview", fehler: false, text: "{}" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv });
    const [eintrag] = await zeilen(datei);
    expect(eintrag!.akteur).toBe("(unbekannter Schlüssel)");
    expect(await readFile(datei, "utf8")).not.toContain(falsch);
  });

  test("Agenten-CLI: agent search zeichnet die gedruckte Ausgabe auf, ohne Schalter nichts", async () => {
    const { root, key, datei } = await vault();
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
  });

  test("Agenten-CLI in Produktion: Ausgabe unverändert, keine Datei, Hinweis auf stderr", async () => {
    const { root, key, datei } = await vault();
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
  });

  test("MCP: das Werkzeugergebnis (und ein Fehlertext) wird so aufgezeichnet, wie der Agent es bekommt; die Cloud nie", async () => {
    const { root, key, datei } = await vault();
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
  });

  test.skipIf(unterWindows)("Wettlauf: wird das Ziel zwischen Prüfung und Schreiben ein Symlink, bleibt die fremde Datei unverändert", async () => {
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
  });

  test.skipIf(unterWindows)("Wettlauf: eine FIFO als Ziel blockiert die Aufzeichnung nicht", async () => {
    const { root, key, datei } = await vault();
    await writeFile(datei, "", { mode: 0o600 });
    const now = () => {
      unlinkSync(datei);
      expect(Bun.spawnSync(["mkfifo", datei]).exitCode).toBe(0);
      return new Date("2026-12-08T08:00:00Z");
    };
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "GEHEIM" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: () => undefined, now })).toBe(false);
  }, 5000);

  test.skipIf(unterWindows)("Datei eines anderen Eigentümers: nichts geschrieben, Meldung auf stderr", async () => {
    const { root, key, datei } = await vault();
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
  });

  test("vorhandene Datei mit Modus 0644 hat danach 0600", async () => {
    const { root, key, datei } = await vault();
    await writeFile(datei, "", "utf8");
    await chmod(datei, 0o644);
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv })).toBe(true);
    expect(statSync(datei).mode & 0o777).toBe(0o600);
    expect(await zeilen(datei)).toHaveLength(1);
  });

  test("fehlendes Elternverzeichnis wird mit 0700 angelegt, aber erst nach den Sperren", async () => {
    const { root, key, temp } = await vault();
    const ordner = join(temp, "lauf", "neu");
    const datei = join(ordner, "kontext.jsonl");
    const aufruf = { vaultRoot: root, key, kanal: "mcp" as const, werkzeug: "bloommd_search", fehler: false, text: "x" };
    const still = { stderr: () => undefined };
    // Sperre 2 (Produktion) und Sperre 3 (Vault außerhalb des Temp-Verzeichnisses): nichts angelegt.
    expect(await zeichneAuf(aufruf, { ...still, env: { [MODELLKONTEXT_ENV]: datei, NODE_ENV: "production" } as NodeJS.ProcessEnv })).toBe(false);
    const fremd = merke(await mkdtemp(join(tmpdir(), "bloommd-fremd-")));
    expect(await zeichneAuf({ ...aufruf, vaultRoot: fremd }, { ...still, env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, temp })).toBe(false);
    expect(existsSync(join(temp, "lauf"))).toBe(false);
    // Freigegeben: Verzeichnisse mit 0700, Datei mit 0600.
    expect(await pruefeSchalter({ [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, root)).toMatchObject({ aktiv: true });
    expect(existsSync(join(temp, "lauf"))).toBe(false);
    expect(await zeichneAuf(aufruf, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv })).toBe(true);
    expect(statSync(join(temp, "lauf")).mode & 0o777).toBe(0o700);
    expect(statSync(ordner).mode & 0o777).toBe(0o700);
    expect(statSync(datei).mode & 0o777).toBe(0o600);
  });

  test("ein Pfad außerhalb des Temp-Verzeichnisses legt kein Verzeichnis an", async () => {
    const { root, key, temp } = await vault();
    const fremd = merke(await mkdtemp(join(tmpdir(), "bloommd-fremd-")));
    const datei = join(fremd, "neu", "kontext.jsonl");
    expect(await zeichneAuf({ vaultRoot: root, key, kanal: "mcp", werkzeug: "bloommd_search", fehler: false, text: "x" }, { env: { [MODELLKONTEXT_ENV]: datei } as NodeJS.ProcessEnv, stderr: () => undefined, temp })).toBe(false);
    expect(existsSync(join(fremd, "neu"))).toBe(false);
  });

  test("ohne Rückruf bleibt der MCP-Server wie bisher", async () => {
    const { root, key } = await vault();
    const optionen = knowledgeServerOptions({ vault: await agentVaultService(root, "x", key) }, "test");
    const wert = (await optionen.call("bloommd_search", { query: WORT, target: "vault" })) as { hits: unknown[] };
    expect(wert.hits.length).toBeGreaterThan(0);
  });
});

describe("Korrekturrunde 1 (#685): Symlink, Zwischenverzeichnis, Hardlink", () => {
  const aufruf = (root: string, key: string) => ({ vaultRoot: root, key, kanal: "mcp" as const, werkzeug: "bloommd_search", fehler: false, text: "GEHEIM" });
  const env = (datei: string) => ({ [MODELLKONTEXT_ENV]: datei }) as NodeJS.ProcessEnv;
  const still = { stderr: () => undefined };
  /** Ruft `tausch` einmal auf, wenn `realpath` mit `ziel` aufgerufen wird (vor dem echten Aufruf), sonst unverändert. */
  const tauscheBeiRealpath = (ziel: string, tausch: () => void, nachher = false) => {
    const echt = fsp.realpath;
    let getauscht = false;
    return spyOn(fsp, "realpath").mockImplementation((async (pfad: string, ...rest: unknown[]) => {
      if (pfad === ziel && !getauscht && !nachher) {
        getauscht = true;
        tausch();
      }
      const ergebnis = await (echt as (p: string, ...r: unknown[]) => Promise<string>)(pfad, ...rest);
      if (pfad === ziel && !getauscht && nachher) {
        getauscht = true;
        tausch();
      }
      return ergebnis;
    }) as typeof fsp.realpath);
  };

  test("datei ist das aufgelöste Elternverzeichnis plus der gesetzte Dateiname", async () => {
    const { root, temp } = await vault();
    await mkdir(join(temp, "echt"));
    await writeFile(join(temp, "echt", "kontext.jsonl"), "", { mode: 0o600 });
    const schalter = await pruefeSchalter(env(join(temp, "echt", "kontext.jsonl")), root);
    expect(schalter).toEqual({ aktiv: true, datei: join(await realpath(temp), "echt", "kontext.jsonl") });
  });

  test.skipIf(unterWindows)("Tausch vor der Prüfung: Symlink auf Fremddatei wird zur regulären Datei, während realpath läuft; Fremddatei bleibt", async () => {
    const { root, key, datei, temp } = await vault();
    const fremd = join(temp, "fremd.txt");
    await writeFile(fremd, "FREMD\n", "utf8");
    await symlink(fremd, datei);
    // Der Tausch kommt, nachdem realpath das Ziel aufgelöst hat und bevor lstat es prüft: Symlink weg, reguläre Datei hin.
    const tausch = () => {
      unlinkSync(datei);
      writeFileSync(datei, "", { mode: 0o600 });
    };
    let spion = tauscheBeiRealpath(datei, tausch, true);
    let schalter;
    try {
      schalter = await pruefeSchalter(env(datei), root);
    } finally {
      spion.mockRestore();
    }
    // Entweder abgelehnt, oder `datei` trägt den gesetzten Namen (nie den der Fremddatei).
    expect(schalter.aktiv ? basename(schalter.datei) : "abgelehnt").toBeOneOf(["abgelehnt", "kontext.jsonl"]);
    unlinkSync(datei);
    symlinkSync(fremd, datei);
    spion = tauscheBeiRealpath(datei, tausch, true);
    try {
      await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) });
    } finally {
      spion.mockRestore();
    }
    expect(readFileSync(fremd, "utf8")).toBe("FREMD\n");
  });

  test.skipIf(unterWindows)("hängender Symlink als Zwischenverzeichnis: abgelehnt, nichts angelegt", async () => {
    const { root, key, temp } = await vault();
    await symlink(join(temp, "nirgends"), join(temp, "lauf"));
    const datei = join(temp, "lauf", "neu", "kontext.jsonl");
    expect(await pruefeSchalter(env(datei), root)).toMatchObject({ aktiv: false, grund: "pfad" });
    expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    expect(existsSync(join(temp, "nirgends"))).toBe(false);
  });

  test.skipIf(unterWindows)("hängender Symlink als Ziel: abgelehnt, nichts angelegt", async () => {
    const { root, key, datei, temp } = await vault();
    await symlink(join(temp, "nirgends.jsonl"), datei);
    expect(await pruefeSchalter(env(datei), root)).toMatchObject({ aktiv: false, grund: "pfad" });
    expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    expect(existsSync(join(temp, "nirgends.jsonl"))).toBe(false);
  });

  test.skipIf(unterWindows)("fehlendes Zwischenverzeichnis wird nach der Prüfung als Symlink angelegt: nichts geschrieben", async () => {
    const { root, key, temp } = await vault();
    const datei = join(temp, "lauf", "neu", "kontext.jsonl");
    const anderswo = join(temp, "anderswo");
    const now = () => {
      mkdirSync(anderswo);
      symlinkSync(anderswo, join(temp, "lauf"));
      return new Date("2026-12-08T08:00:00Z");
    };
    expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei), now })).toBe(false);
    expect(existsSync(join(anderswo, "neu"))).toBe(false);
  });

  test.skipIf(unterWindows)("Verzeichnis im Pfad gehört einem anderen Nutzer: nichts angelegt, nichts geschrieben", async () => {
    const { root, key, temp } = await vault();
    await mkdir(join(temp, "lauf"));
    const datei = join(temp, "lauf", "kontext.jsonl");
    const getuid = spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);
    try {
      expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    } finally {
      getuid.mockRestore();
    }
    expect(existsSync(datei)).toBe(false);
  });

  test.skipIf(unterWindows)("nach dem Öffnen gegen eine andere Datei getauscht (dev/ino): nichts geschrieben", async () => {
    const { root, key, datei, temp } = await vault();
    await writeFile(datei, "", { mode: 0o600 });
    const andere = join(temp, "andere.jsonl");
    await writeFile(andere, "ANDERE\n", { mode: 0o600 });
    const spion = tauscheBeiRealpath(datei, () => renameSync(andere, datei));
    try {
      expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    } finally {
      spion.mockRestore();
    }
    expect(readFileSync(datei, "utf8")).toBe("ANDERE\n");
  });

  test.skipIf(unterWindows)("nach dem Öffnen gegen einen Symlink auf eine Fremddatei getauscht: nichts geschrieben", async () => {
    const { root, key, datei, temp } = await vault();
    await writeFile(datei, "", { mode: 0o600 });
    const fremd = join(temp, "fremd.txt");
    await writeFile(fremd, "FREMD\n", "utf8");
    const spion = tauscheBeiRealpath(datei, () => {
      unlinkSync(datei);
      symlinkSync(fremd, datei);
    });
    try {
      expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    } finally {
      spion.mockRestore();
    }
    expect(readFileSync(fremd, "utf8")).toBe("FREMD\n");
  });

  test("Hardlink als Ziel: abgelehnt, Fremddatei unverändert", async () => {
    const { root, key, datei, temp } = await vault();
    const fremd = join(temp, "fremd.txt");
    await writeFile(fremd, "FREMD\n", { mode: 0o600 });
    linkSync(fremd, datei);
    expect(await pruefeSchalter(env(datei), root)).toMatchObject({ aktiv: false, grund: "pfad" });
    expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei) })).toBe(false);
    expect(readFileSync(fremd, "utf8")).toBe("FREMD\n");
  });

  test("Hardlink nach der Prüfung: am Handle abgelehnt, Fremddatei unverändert", async () => {
    const { root, key, datei, temp } = await vault();
    const fremd = join(temp, "fremd.txt");
    await writeFile(fremd, "FREMD\n", { mode: 0o600 });
    await writeFile(datei, "", { mode: 0o600 });
    const now = () => {
      unlinkSync(datei);
      linkSync(fremd, datei);
      return new Date("2026-12-08T08:00:00Z");
    };
    expect(await zeichneAuf(aufruf(root, key), { ...still, env: env(datei), now })).toBe(false);
    expect(readFileSync(fremd, "utf8")).toBe("FREMD\n");
  });
});
