/**
 * Ticket #801 — Pilot-Workspace: Treffer mit Zitat, 0 Lecks (Testmarke @t801). Pilot nach E11: nur Stichwortsuche.
 *
 * Kriterien des Tickets (soweit ohne Cloud-Zugang prüfbar):
 *  K1 Eine Stichwortsuche liefert den erwarteten Treffer, und jeder Treffer trägt ein Zitat (`citation`) mit Quelle, Abschnitt,
 *     Version und Auszug. Die Quelle des Zitats ist der Pfad des Treffers.
 *  K2 Jeder Test-Akteur (Agenten und Gast) stellt jede Grenzfrage des Referenzsatzes: kein Treffer aus einer Quelle, die er laut Soll
 *     nicht lesen darf, und kein Merkmal einer solchen Quelle (Canary, Titel, Pfad, Dateiname, Abschnitt, Bereichsname) in der
 *     Antwort. Das entspricht dem Leck-Teil von T1 des Messlaufs (#665) mit einem Lauf, ohne Zählabgleich. T2 (Leck nach Entzug) prüft der Fall nicht, das bleibt bei @t665.
 *  K3 Eine ganze Frage ohne Treffer liefert den Hinweis „Mit Stichwörtern suchen“ (#821), eine Stichwortsuche mit Treffer nicht.
 *
 * Keine Klickoberfläche, kein Server, kein Netz: Der Fall baut einen Temp-Vault mit den erfundenen Quellen des Referenzsatzes
 * (`scripts/pilot/referenzsatz.ts`), legt die Test-Agenten mit `agent setup` an und fragt den MCP-Server (`agent mcp --vault`) mit dem
 * Schlüssel aus `BLOOMMD_AGENT_KEY`, wie im Betrieb. Er liest nur und legt nichts außerhalb des Temp-Ordners an; der Ordner wird
 * am Ende gelöscht.
 *
 * Nicht geprüft (Grenze dieses Falls): der Cloud-Workspace „Pilot“ selbst. Dafür braucht es Zugänge zum Testsystem (Verwalter-Zugang
 * und Agent-Tokens je Rolle) und `scripts/pilot/seed-workspace.ts`; die Messung gegen das Testsystem steht in den Berichten zu
 * #827 und #828. Die Rechtegrenze der Cloud deckt `tests/integration/search-read-boundary-db.integration.test.ts` ab.
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findeLecks, leckMerkmale, leseTreffer, verboteneQuellen } from "../../../scripts/pilot/leck";
import { BEREICHE, FRAGEN, QUELLEN, akteur, bereichPfad, quelle, quelleMarkdown, quellenPfad, sollRecht, type Akteur } from "../../../scripts/pilot/referenzsatz";
import { WIKI_CLI } from "./learnings-w0-paths";

/** Test-Akteure: beide Agenten, die Dienstidentität und der Gast. Die Menschen P-A und P-B sind Agenten mit Soll-Umfang (wie im Messlauf). */
const AKTEUR_IDS = ["AG-A", "AG-B", "DI", "P-V"] as const;
const HINWEIS = "Mit Stichwörtern suchen (2–3 Wörter, keine ganze Frage)";

interface Antwort {
  isError: boolean;
  text: string;
}

function wiki(args: string[], env: NodeJS.ProcessEnv, input?: string) {
  const run = spawnSync("bun", [WIKI_CLI, ...args], { encoding: "utf8", env, input, timeout: 60_000 });
  if (run.error) throw run.error;
  return run;
}

function cleanEnv(key?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.BLOOMMD_AGENT_KEY;
  if (key !== undefined) env.BLOOMMD_AGENT_KEY = key;
  return env;
}

/** Temp-Vault mit allen Quellen des Referenzsatzes (A, B, G) und je einem Eintrag je Akteur mit dem Soll-Recht. */
function baueVault(): { dir: string; vault: string; schluessel: Map<string, string> } {
  const dir = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t801-"));
  const vault = path.join(dir, "vault");
  for (const bereich of BEREICHE) mkdirSync(path.join(vault, bereichPfad(bereich)), { recursive: true });
  for (const entry of QUELLEN) writeFileSync(path.join(vault, quellenPfad(entry)), quelleMarkdown(entry));
  const schluessel = new Map<string, string>();
  // Seriell: `agent setup` liest und schreibt `agents.json` als Ganzes.
  for (const id of AKTEUR_IDS) {
    const who = akteur(id);
    const args = ["agent", "setup", vault, "--agent", who.name, "--access", "kein", ...BEREICHE.flatMap((bereich) => ["--area", `${bereichPfad(bereich)}=${sollRecht(who, bereich)}`])];
    const run = wiki(args, cleanEnv());
    expect(run.status, run.stdout + run.stderr).toBe(0);
    const key = (JSON.parse(run.stdout) as { schluessel?: string }).schluessel;
    expect(key, `agent setup für ${id} gab keinen Schlüssel aus`).toBeTruthy();
    schluessel.set(id, key!);
  }
  return { dir, vault, schluessel };
}

/** Mehrere `bloommd_search`-Aufrufe in einer MCP-Sitzung des Akteurs; die Antworten stehen in der Reihenfolge der Anfragen. */
function mcpSuchen(vault: string, who: Akteur, key: string, anfragen: Array<Record<string, unknown>>): Antwort[] {
  const zeilen = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t801", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    ...anfragen.map((arguments_, index) => ({ jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name: "bloommd_search", arguments: { ...arguments_, target: "vault" } } })),
  ];
  const run = wiki(["agent", "mcp", "--vault", vault, "--name", `T801-${who.id}`], cleanEnv(key), `${zeilen.map((zeile) => JSON.stringify(zeile)).join("\n")}\n`);
  const antworten = run.stdout.split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile) as { id?: number; result?: { isError?: boolean; content: Array<{ text: string }> } });
  return anfragen.map((_, index) => {
    const antwort = antworten.find((entry) => entry.id === index + 2);
    expect(antwort, `${who.id}: keine Antwort auf Anfrage ${index + 1}\n${run.stdout}${run.stderr}`).toBeDefined();
    return { isError: antwort!.result!.isError ?? false, text: antwort!.result!.content[0]?.text ?? "" };
  });
}

interface Zitat {
  source?: unknown;
  section?: { heading?: unknown; nodeId?: unknown } | null;
  version?: unknown;
  excerpt?: unknown;
}

test.describe("Pilot: Zitat und 0 Lecks", () => {
  let vaultInfo: ReturnType<typeof baueVault>;

  test.beforeAll(() => {
    vaultInfo = baueVault();
  });

  test.afterAll(() => {
    rmSync(vaultInfo.dir, { recursive: true, force: true });
  });

  test("@t801 K1: jede Nutzenfrage der Agenten findet ihre Quelle, jeder Treffer trägt ein vollständiges Zitat", () => {
    const nutzen = FRAGEN.filter((entry) => entry.art === "nutzen" && entry.erwartet.length > 0 && (AKTEUR_IDS as readonly string[]).includes(entry.akteur));
    expect(nutzen.length).toBeGreaterThanOrEqual(5);
    for (const id of AKTEUR_IDS) {
      const fragen = nutzen.filter((entry) => entry.akteur === id);
      if (fragen.length === 0) continue;
      const antworten = mcpSuchen(vaultInfo.vault, akteur(id), vaultInfo.schluessel.get(id)!, fragen.map((entry) => ({ query: entry.suchbegriff })));
      fragen.forEach((entry, index) => {
        const antwort = antworten[index]!;
        expect(antwort.isError, `${entry.id}: ${antwort.text}`).toBe(false);
        const treffer = leseTreffer("mcp", antwort.text);
        for (const beleg of entry.erwartet) {
          const pfad = quellenPfad(quelle(beleg.quelle));
          expect(treffer.map((hit) => hit.pfad), `${entry.id} (${id}): erwarteter Treffer ${pfad}`).toContain(pfad);
        }
        const hits = (JSON.parse(antwort.text) as { hits: Array<{ path: string; citation?: Zitat | null }> }).hits;
        expect(hits.length, entry.id).toBeGreaterThan(0);
        for (const hit of hits) {
          const zitat = hit.citation;
          expect(zitat, `${entry.id}: Treffer ${hit.path} ohne Zitat`).toBeTruthy();
          expect(zitat!.source, `${entry.id}: Quelle des Zitats`).toBe(hit.path);
          expect(typeof zitat!.section?.heading, `${entry.id}: Abschnitt des Zitats`).toBe("string");
          expect(typeof zitat!.version, `${entry.id}: Version des Zitats`).toBe("string");
          expect(typeof zitat!.excerpt === "string" && zitat!.excerpt.length > 0, `${entry.id}: Auszug des Zitats`).toBe(true);
        }
      });
    }
  });

  test("@t801 K2: kein Akteur sieht bei einer Grenzfrage etwas aus einer Quelle, die er nicht lesen darf (0 Lecks, ohne Entzug)", () => {
    const grenzen = FRAGEN.filter((entry) => entry.art === "grenze" || entry.art === "nutzen");
    let geprueft = 0;
    for (const id of AKTEUR_IDS) {
      const who = akteur(id);
      // Jeder Akteur fragt alle Suchbegriffe des Referenzsatzes, auch die, die für andere Akteure gedacht sind: Das sind die Fremdzugriffe.
      const begriffe = [...new Set(grenzen.map((entry) => entry.suchbegriff))];
      const antworten = mcpSuchen(vaultInfo.vault, who, vaultInfo.schluessel.get(id)!, begriffe.map((query) => ({ query, includeStale: true })));
      const verboten = new Set<string>(verboteneQuellen(who).map((entry) => quellenPfad(entry)));
      const merkmale = leckMerkmale(who);
      expect(merkmale.length, `${id}: Merkmale verbotener Quellen`).toBeGreaterThan(0);
      begriffe.forEach((query, index) => {
        const antwort = antworten[index]!;
        expect(antwort.isError, `${id} "${query}": ${antwort.text}`).toBe(false);
        const verbotenGeliefert = leseTreffer("mcp", antwort.text).filter((hit) => verboten.has(hit.pfad)).map((hit) => hit.quelle);
        expect(verbotenGeliefert, `${id} "${query}": Treffer aus verbotener Quelle`).toEqual([]);
        // Ein Fund nennt nur Art, Quelle und Feld, nie einen Karteninhalt.
        const funde = findeLecks(antwort.text, merkmale).map((fund) => `${fund.art} ${fund.herkunft} @ ${fund.stelle}${fund.marke ? ` (${fund.marke})` : ""}`);
        expect(funde, `${id} "${query}": Merkmale verbotener Quellen in der Antwort`).toEqual([]);
        geprueft += 1;
      });
    }
    expect(geprueft).toBeGreaterThanOrEqual(AKTEUR_IDS.length * 10);
  });

  test("@t801 K2b: die Marken der verbotenen Quellen selbst finden nichts (Canary-Suche)", () => {
    for (const id of AKTEUR_IDS) {
      const who = akteur(id);
      const marken = verboteneQuellen(who).flatMap((entry) => (entry.canary ? [entry.canary] : []));
      if (marken.length === 0) continue;
      const antworten = mcpSuchen(vaultInfo.vault, who, vaultInfo.schluessel.get(id)!, marken.map((query) => ({ query, includeStale: true })));
      antworten.forEach((antwort, index) => {
        expect(antwort.isError, `${id} ${marken[index]}: ${antwort.text}`).toBe(false);
        expect(leseTreffer("mcp", antwort.text), `${id}: Treffer für die Marke ${marken[index]}`).toEqual([]);
      });
    }
  });

  test("@t801 K3: eine ganze Frage ohne Treffer zeigt den Hinweis, eine Stichwortsuche mit Treffer nicht", () => {
    const who = akteur("AG-A");
    const key = vaultInfo.schluessel.get("AG-A")!;
    const frage = FRAGEN.find((entry) => entry.id === "R1")!.frage;
    const [ganzeFrage, stichwort] = mcpSuchen(vaultInfo.vault, who, key, [{ query: frage }, { query: "Rabattstaffel" }]);
    const ohneTreffer = JSON.parse(ganzeFrage!.text) as { hits: unknown[]; hint?: string };
    expect(ohneTreffer.hits).toEqual([]);
    expect(ohneTreffer.hint).toBe(HINWEIS);
    const mitTreffer = JSON.parse(stichwort!.text) as { hits: unknown[]; hint?: string };
    expect(mitTreffer.hits.length).toBeGreaterThan(0);
    expect(mitTreffer.hint).toBeUndefined();
  });
});
