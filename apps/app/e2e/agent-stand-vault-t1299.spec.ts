/**
 * Ticket #1299 — Freigegebene Stände im Vault (Agenten-CLI `bloommd-wiki agent stand …` und `agent context --stand`).
 * Alle Fälle tragen @t1299. Jeder Fall legt seinen Temp-Vault selbst an und räumt ihn weg (Muster `freigabe-vault-t636.spec.ts`);
 * keine Klickoberfläche, kein Server. Die REST-Seite (K8) prüft `agent-stand-rest-t1299.spec.ts`.
 *
 *  K1 Der Owner schreibt Karten unter einem Namen fest: je Karte Pfad, Hash und Inhalt als Kopie unter `Staende/<name>/`.
 *  K2 `agent context --stand` liefert nach einer Änderung der Karte noch den festgeschriebenen Text, auch für einen Agenten;
 *     ohne `--stand` kommt die klare Meldung `stand_fehlt`.
 *  K3 Gegenprobe: Mit Agentenschlüssel sind anlegen, zuruecksetzen und import `nur_owner` (Exitcode 1), und es wird nichts geschrieben.
 *  K4 `vergleich` nennt je Karte neu, entfernt, geaendert (alter und neuer Hash) oder gleich.
 *  K5 `zuruecksetzen` schreibt die Karten zurück (fehlende wieder angelegt), mit Eintrag im Änderungslog; `undo` nimmt es zurück.
 *  K6 `export` ergibt ein OKF-v0.2-Bundle, `lint` findet nichts, `import` in einen anderen Vault ergibt denselben Stand mit denselben Hashes.
 *  K7 Ein Agent mit `kein` auf einem Bereich sieht dessen Karten auch aus einem Stand nicht (zeigen, context, vergleich, export),
 *     nur die Anzahl `ausgeblendet`, nie Pfad oder Inhalt.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WIKI_CLI } from "./learnings-w0-paths";

const GEHEIM = "Quarkstrudel";
const card = (title: string, text: string) => `# ${title} <!-- bloommd:id=root01 -->\n\n## Inhalt <!-- bloommd:id=n01 -->\n\n${text}\n`;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, any>;
}

/** `key` undefined: der Owner (ohne BLOOMMD_AGENT_KEY); sonst der Agent mit diesem Schlüssel. */
function cli(args: string[], key?: string): Run {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  delete env.BLOOMMD_TOKEN;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  const result = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, timeout: 60_000 });
  if (result.error) throw result.error;
  let json: Record<string, any> = {};
  try {
    json = JSON.parse(result.stdout) as Record<string, any>;
  } catch {
    // Ausgaben ohne JSON (lint im Textformat, Hilfe) bleiben in stdout.
  }
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, json };
}

const ok = (run: Run): Run => {
  expect(run.code, run.stdout + run.stderr).toBe(0);
  return run;
};

function vault(): { dir: string; v: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t1299-"));
  const v = path.join(dir, "vault");
  const files: Record<string, string> = {
    "Arbeit/Release.md": card("Release", "Version 1"),
    "Arbeit/Plan.md": card("Plan", "Erst Entwurf"),
    "Privat/Gehalt.md": card("Gehalt", GEHEIM),
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(v, file)), { recursive: true });
    writeFileSync(path.join(v, file), content);
  }
  return { dir, v };
}

/** Legt einen Agenten an und gibt seinen Schlüssel zurück. */
function agent(v: string, name: string, access: string, areas: string[] = []): string {
  const args = ["agent", "setup", v, "--agent", name, "--access", access, ...areas.flatMap((area) => ["--area", area])];
  return (ok(cli(args)).json as { schluessel: string }).schluessel;
}

const read = (v: string, file: string) => readFileSync(path.join(v, file), "utf8");
const standFiles = (v: string): string[] => (existsSync(path.join(v, "Staende")) ? readdirSync(path.join(v, "Staende"), { recursive: true }).map(String).sort() : []);
const create = (v: string, name: string, ...files: string[]) => ok(cli(["agent", "stand", "anlegen", name, ...files, "--vault", v]));

test.describe("Freigegebene Stände im Vault (#1299)", () => {
  test("K1: anlegen schreibt Pfad, Hash und Inhalt fest; liste und zeigen nennen sie @t1299", () => {
    const { dir, v } = vault();
    try {
      const created = create(v, "skills-agent-x-v3", "Arbeit/Release.md", "Arbeit/Plan.md");
      expect(created.json.ok).toBe(true);
      expect(created.json.name).toBe("skills-agent-x-v3");
      expect(created.json.angelegt_am).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect((created.json.karten as Array<{ pfad: string; hash: string }>).map((entry) => entry.pfad)).toEqual(["Arbeit/Release.md", "Arbeit/Plan.md"]);
      for (const entry of created.json.karten as Array<{ hash: string }>) expect(entry.hash).toMatch(/^[0-9a-f]{16}$/);
      // Speicherform: Manifest plus Markdown-Kopie je Karte im Bereich Staende/<name>/
      expect(standFiles(v)).toEqual(["skills-agent-x-v3", "skills-agent-x-v3/Plan.md", "skills-agent-x-v3/Release.md", "skills-agent-x-v3/Stand-Manifest.md"]);
      expect(read(v, "Staende/skills-agent-x-v3/Release.md")).toBe(card("Release", "Version 1"));
      expect(read(v, "Staende/skills-agent-x-v3/Stand-Manifest.md")).toContain('"okf_version": "0.2"');

      const list = ok(cli(["agent", "stand", "liste", "--vault", v]));
      expect(list.json.staende).toEqual([expect.objectContaining({ name: "skills-agent-x-v3", karten: 2 })]);
      const shown = ok(cli(["agent", "stand", "zeigen", "skills-agent-x-v3", "--inhalt", "--vault", v]));
      expect(shown.json.karten).toEqual([
        expect.objectContaining({ pfad: "Arbeit/Release.md", inhalt: card("Release", "Version 1") }),
        expect.objectContaining({ pfad: "Arbeit/Plan.md", inhalt: card("Plan", "Erst Entwurf") }),
      ]);
      // Ein vorhandener Name wird nie überschrieben; eine fehlende Karte schreibt nichts.
      expect(cli(["agent", "stand", "anlegen", "skills-agent-x-v3", "Arbeit/Plan.md", "--vault", v]).json.code).toBe("stand_existiert");
      const missing = cli(["agent", "stand", "anlegen", "v9", "Arbeit/Release.md", "Arbeit/Gibtsnicht.md", "--vault", v]);
      expect(missing.code).toBe(1);
      expect(missing.json.code).toBe("karte_fehlt");
      expect(standFiles(v).filter((file) => file.startsWith("v9"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K2: context --stand liefert nach einer Änderung den festgeschriebenen Text; ohne --stand die klare Meldung @t1299", () => {
    const { dir, v } = vault();
    try {
      create(v, "v1", "Arbeit/Release.md");
      writeFileSync(path.join(v, "Arbeit/Release.md"), card("Release", "Version 2 (neu)"));
      const key = agent(v, "Skill-Agent", "read");
      for (const run of [cli(["agent", "context", "--stand", "v1", "--vault", v]), cli(["agent", "context", "--stand", "v1", "--vault", v], key)]) {
        ok(run);
        expect(run.json.karten).toEqual([expect.objectContaining({ pfad: "Arbeit/Release.md", inhalt: card("Release", "Version 1") })]);
        expect(run.stdout).not.toContain("Version 2");
      }
      // Die Karte selbst hat den neuen Text: der Stand ist nicht der neueste.
      expect(read(v, "Arbeit/Release.md")).toContain("Version 2 (neu)");

      const without = cli(["agent", "context", "--vault", v], key);
      expect(without.code).toBe(1);
      expect(without.json).toMatchObject({ ok: false, code: "stand_fehlt" });
      expect(without.json.fehler).toContain("--stand");
      expect(without.stdout).not.toContain("Version");
      expect(cli(["agent", "context", "--stand", "gibtsnicht", "--vault", v], key).json.code).toBe("stand_unbekannt");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K3: mit Agentenschlüssel sind anlegen, zuruecksetzen und import nur_owner; nichts wird geschrieben @t1299", () => {
    const { dir, v } = vault();
    try {
      const key = agent(v, "Schreiber", "write");
      const refused = cli(["agent", "stand", "anlegen", "x", "Arbeit/Release.md", "--vault", v], key);
      expect(refused.code).toBe(1);
      expect(refused.json).toMatchObject({ ok: false, code: "nur_owner" });
      expect(standFiles(v)).toEqual([]);
      // Auch ein unbekannter oder leerer Schlüssel ist kein Owner.
      expect(cli(["agent", "stand", "anlegen", "x", "Arbeit/Release.md", "--vault", v], "falsch").json.code).toBe("nur_owner");
      expect(cli(["agent", "stand", "anlegen", "x", "Arbeit/Release.md", "--vault", v], "").json.code).toBe("nur_owner");

      create(v, "v1", "Arbeit/Release.md");
      writeFileSync(path.join(v, "Arbeit/Release.md"), card("Release", "Version 2"));
      const reset = cli(["agent", "stand", "zuruecksetzen", "v1", "--vault", v], key);
      expect(reset.code).toBe(1);
      expect(reset.json.code).toBe("nur_owner");
      expect(read(v, "Arbeit/Release.md")).toContain("Version 2");

      const bundle = path.join(dir, "bundle");
      ok(cli(["agent", "stand", "export", "v1", bundle, "--vault", v]));
      const other = vault();
      try {
        const otherKey = agent(other.v, "Schreiber", "write");
        const imported = cli(["agent", "stand", "import", bundle, "--vault", other.v], otherKey);
        expect(imported.json.code).toBe("nur_owner");
        expect(standFiles(other.v)).toEqual([]);
      } finally {
        rmSync(other.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K4: vergleich nennt je Karte neu, entfernt, geaendert oder gleich @t1299", () => {
    const { dir, v } = vault();
    try {
      create(v, "v1", "Arbeit/Release.md", "Arbeit/Plan.md");
      const v1 = ok(cli(["agent", "stand", "zeigen", "v1", "--vault", v])).json.karten as Array<{ pfad: string; hash: string }>;
      writeFileSync(path.join(v, "Arbeit/Release.md"), card("Release", "Version 2"));
      create(v, "v2", "Arbeit/Release.md", "Privat/Gehalt.md");
      const v2 = ok(cli(["agent", "stand", "zeigen", "v2", "--vault", v])).json.karten as Array<{ pfad: string; hash: string }>;
      const hash = (list: typeof v1, pfad: string) => list.find((entry) => entry.pfad === pfad)!.hash;

      const compared = ok(cli(["agent", "stand", "vergleich", "v1", "v2", "--vault", v])).json;
      expect(compared.karten).toEqual([
        { pfad: "Arbeit/Plan.md", status: "entfernt", alt: hash(v1, "Arbeit/Plan.md") },
        { pfad: "Arbeit/Release.md", status: "geaendert", alt: hash(v1, "Arbeit/Release.md"), neu: hash(v2, "Arbeit/Release.md") },
        { pfad: "Privat/Gehalt.md", status: "neu", neu: hash(v2, "Privat/Gehalt.md") },
      ]);
      expect(compared.zusammenfassung).toEqual({ neu: 1, entfernt: 1, geaendert: 1, gleich: 0 });
      expect(ok(cli(["agent", "stand", "vergleich", "v1", "v1", "--vault", v])).json.zusammenfassung).toEqual({ neu: 0, entfernt: 0, geaendert: 0, gleich: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K5: zuruecksetzen schreibt die Karten zurück, legt fehlende neu an, steht im Log und lässt sich rückgängig machen @t1299", () => {
    const { dir, v } = vault();
    try {
      create(v, "v1", "Arbeit/Release.md", "Arbeit/Plan.md", "Privat/Gehalt.md");
      writeFileSync(path.join(v, "Arbeit/Release.md"), card("Release", "Version 2"));
      rmSync(path.join(v, "Arbeit/Plan.md"));

      const reset = ok(cli(["agent", "stand", "zuruecksetzen", "v1", "--vault", v])).json;
      expect((reset.geschrieben as Array<{ pfad: string; aktion: string }>).map((entry) => [entry.pfad, entry.aktion])).toEqual([["Arbeit/Release.md", "zurueckgesetzt"], ["Arbeit/Plan.md", "angelegt"]]);
      expect(reset.unveraendert).toEqual(["Privat/Gehalt.md"]);
      expect(read(v, "Arbeit/Release.md")).toBe(card("Release", "Version 1"));
      expect(read(v, "Arbeit/Plan.md")).toBe(card("Plan", "Erst Entwurf"));

      // Änderungslog (Historie) und Rücknahme mit der changeId
      const log = ok(cli(["agent", "log", v])).stdout;
      expect(log).toContain("bloommd_stand_reset");
      const [release, plan] = reset.geschrieben as Array<{ changeId: string }>;
      ok(cli(["agent", "undo", v, release!.changeId]));
      expect(read(v, "Arbeit/Release.md")).toContain("Version 2");
      ok(cli(["agent", "undo", v, plan!.changeId]));
      expect(existsSync(path.join(v, "Arbeit/Plan.md"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("K6: export ist ein OKF-v0.2-Bundle ohne lint-Befund, import ergibt denselben Stand mit denselben Hashes @t1299", () => {
    const { dir, v } = vault();
    const other = vault();
    try {
      // Eine Karte ohne `type` (bekommt für das Bundle eines) und eine mit Kopf und `type`.
      writeFileSync(path.join(v, "Arbeit/Konzept.md"), `---\ntype: konzept\ntitle: Konzept\n---\n# Konzept <!-- bloommd:id=k1 -->\n\nText\n`);
      create(v, "skills-v3", "Arbeit/Release.md", "Arbeit/Plan.md", "Arbeit/Konzept.md");
      const bundle = path.join(dir, "bundle");
      const exported = ok(cli(["agent", "stand", "export", "skills-v3", bundle, "--vault", v]));
      expect(exported.json).toMatchObject({ ok: true, name: "skills-v3", karten: 3 });
      expect(readdirSync(bundle, { recursive: true }).map(String).sort()).toEqual([
        "index.md",
        "karten",
        "karten/001-Release.md",
        "karten/002-Plan.md",
        "karten/003-Konzept.md",
        "log.md",
        "stand.json",
      ]);
      expect(readFileSync(path.join(bundle, "index.md"), "utf8")).toMatch(/okf_version: ["']0\.2["']/);
      expect(JSON.parse(readFileSync(path.join(bundle, "stand.json"), "utf8"))).toMatchObject({ format: "bloommd-stand", okf_version: "0.2", name: "skills-v3" });

      const lint = cli(["lint", bundle, "--format", "json"]);
      expect(lint.code, lint.stdout + lint.stderr).toBe(0);
      expect(lint.json).toEqual({ ok: true, issues: [] });

      // Ein nicht leerer Zielordner wird nicht überschrieben.
      expect(cli(["agent", "stand", "export", "skills-v3", bundle, "--vault", v]).json.code).toBe("ordner_nicht_leer");

      const imported = ok(cli(["agent", "stand", "import", bundle, "--vault", other.v]));
      expect(imported.json.name).toBe("skills-v3");
      const before = ok(cli(["agent", "stand", "zeigen", "skills-v3", "--inhalt", "--vault", v])).json;
      const after = ok(cli(["agent", "stand", "zeigen", "skills-v3", "--inhalt", "--vault", other.v])).json;
      expect(after.karten).toEqual(before.karten);
      expect(after.angelegt_am).toBe(before.angelegt_am);
      expect(after.angelegt_von).toBe(before.angelegt_von);
      // Ein zweiter Import ändert nichts; eine veränderte Kopie wird abgelehnt.
      expect(cli(["agent", "stand", "import", bundle, "--vault", other.v]).json.code).toBe("stand_existiert");
      writeFileSync(path.join(bundle, "karten/001-Release.md"), card("Release", "Manipuliert"));
      const third = vault();
      try {
        expect(cli(["agent", "stand", "import", bundle, "--vault", third.v]).json.code).toBe("hash_stimmt_nicht");
        expect(standFiles(third.v)).toEqual([]);
      } finally {
        rmSync(third.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(other.dir, { recursive: true, force: true });
    }
  });

  test("K7: ein Agent sieht Karten eines Bereichs mit kein auch aus dem Stand nicht @t1299", () => {
    const { dir, v } = vault();
    try {
      create(v, "alles", "Arbeit/Release.md", "Privat/Gehalt.md");
      create(v, "nur-privat", "Privat/Gehalt.md");
      const key = agent(v, "Leser", "read", ["Privat=kein"]);

      const shown = ok(cli(["agent", "stand", "zeigen", "alles", "--inhalt", "--vault", v], key));
      expect((shown.json.karten as Array<{ pfad: string }>).map((entry) => entry.pfad)).toEqual(["Arbeit/Release.md"]);
      expect(shown.json.ausgeblendet).toBe(1);
      const context = ok(cli(["agent", "context", "--stand", "alles", "--vault", v], key));
      expect(context.json.karten).toHaveLength(1);
      expect(context.json.ausgeblendet).toBe(1);
      const list = ok(cli(["agent", "stand", "liste", "--vault", v], key));
      expect((list.json.staende as Array<{ name: string; karten: number }>).map((entry) => [entry.name, entry.karten])).toEqual([["alles", 1], ["nur-privat", 0]]);
      const compared = ok(cli(["agent", "stand", "vergleich", "alles", "nur-privat", "--vault", v], key));
      expect(compared.json.karten).toEqual([{ pfad: "Arbeit/Release.md", status: "entfernt", alt: expect.any(String) }]);

      const bundle = path.join(dir, "bundle");
      const exported = ok(cli(["agent", "stand", "export", "alles", bundle, "--vault", v], key));
      expect(exported.json).toMatchObject({ karten: 1, ausgeblendet: 1 });

      // Weder Pfad noch Inhalt der verborgenen Karte tauchen in irgendeiner Antwort oder Datei auf.
      const everything = [shown.stdout, context.stdout, list.stdout, compared.stdout, exported.stdout];
      for (const file of readdirSync(bundle, { recursive: true }).map(String)) {
        if (file.endsWith(".md") || file.endsWith(".json")) everything.push(file, readFileSync(path.join(bundle, file), "utf8"));
      }
      for (const text of everything) {
        expect(text).not.toContain(GEHEIM);
        expect(text).not.toContain("Gehalt");
        expect(text).not.toContain("Privat");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
