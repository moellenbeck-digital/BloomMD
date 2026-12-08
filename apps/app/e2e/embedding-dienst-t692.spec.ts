/**
 * Ticket #692 — Embedding-Dienst (BGE-M3 im Cluster, W12-4). Alle Fälle tragen @t692.
 *
 * Kriterien des Tickets (Nacharbeit nach Testsystem):
 *  K1 Mit erreichbarem Dienst liefert `@t692` grün: Beispiel-Embedding mit Modell-ID `bge-m3-int8:1024` und Dimension 1024,
 *     `bun run pilot:embedding-probe` endet mit Exit 0.
 *  K2 Ohne erreichbaren Dienst ist `@t692` rot und meldet „Dienst nicht erreichbar“ samt URL, statt übersprungen zu werden.
 *  K3 Der Test legt keine Daten an und lässt nichts übrig (nur lesende Anfrage an den Dienst, TMPDIR zeigt auf einen frischen,
 *     danach leeren Ordner).
 *
 * Keine Klickoberfläche, kein Server der App (Muster `pilot-messlauf-t665.spec.ts`): der Test ruft die Probe gegen die URL aus
 * `PLAYWRIGHT_EMBEDDING_URL` auf (Pflicht, z. B. `http://<embedding-host>:7997`; `<embedding-host>` ist ein Platzhalter, den echten
 * Wert nennen die Umgebung bzw. das GitOps-Repo). Fehlt die Variable, ist K1 rot mit klarer Meldung (kein `test.skip`).
 * Voraussetzung ist ein ausgerollter, erreichbarer Dienst; sonst scheitert der Test (kein `test.skip`). Lokal startet der Dienst
 * aus `deploy/local/embedding/` (siehe dessen README).
 */
import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
/**
 * URL des Dienstes aus `PLAYWRIGHT_EMBEDDING_URL` (Pflicht). Fehlt sie, ist sie leer oder keine http(s)-URL, wirft die Funktion mit
 * Meldung (analog zu `PLAYWRIGHT_BASE_URL` in `playwright.testsystem.config.ts`). Aufgerufen im Fall K1, nicht beim Laden der Datei,
 * damit `--list` und der Kontrollfall K2 auch ohne die Variable laufen.
 */
function dienstUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const url = env.PLAYWRIGHT_EMBEDDING_URL?.trim();
  if (!url) {
    throw new Error(
      "PLAYWRIGHT_EMBEDDING_URL is not set. embedding-dienst-t692.spec.ts needs the URL of a running embedding service. " +
        "Example: PLAYWRIGHT_EMBEDDING_URL=http://<embedding-host>:7997 bunx playwright test -c playwright.testsystem.config.ts --grep @t692 " +
        "(see apps/app/e2e/README.md)",
    );
  }
  // Without a scheme (`host:7997`) `new URL` reads the host as the scheme; so only http: and https: count. The value is
  // never printed: it names the internal host.
  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    // Not a URL at all: same message as a wrong scheme below.
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error("PLAYWRIGHT_EMBEDDING_URL is not a valid http(s) URL. Expected e.g. http://<embedding-host>:7997 (see apps/app/e2e/README.md)");
  }
  return url;
}

interface Probe {
  code: number;
  stdout: string;
  stderr: string;
  /** Inhalt des Temp-Ordners nach dem Lauf. */
  uebrig: string[];
}

function probe(url: string): Probe {
  const tmp = mkdtempSync(path.join(tmpdir(), "bloommd-e2e-t692-"));
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, BLOOMMD_EMBEDDING_URL: url };
    // Modell-ID, Dimension und Zeitlimit kommen aus den Standardwerten des Adapters, nicht aus der Umgebung des Läufers.
    for (const name of ["BLOOMMD_EMBEDDING_MODEL_ID", "BLOOMMD_EMBEDDING_DIMENSION", "BLOOMMD_EMBEDDING_TIMEOUT_MS", "BLOOMMD_EMBEDDING_BATCH_SIZE", "BLOOMMD_EMBEDDING_REQUEST_MODEL"]) delete env[name];
    const run = spawnSync("bun", ["run", "pilot:embedding-probe"], { cwd: REPO, encoding: "utf8", env, timeout: 3 * 60_000, maxBuffer: 4 * 1024 * 1024 });
    if (run.error) throw run.error;
    return { code: run.status ?? -1, stdout: run.stdout, stderr: run.stderr, uebrig: readdirSync(tmp) };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Ein Port, auf dem sicher nichts lauscht (kurz geöffnet, wieder geschlossen). */
async function freierPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

test.describe("Embedding-Dienst", () => {
  test("@t692 K1 Dienst erreichbar: Beispiel-Embedding bge-m3-int8:1024, Dimension 1024, Exit 0 (K2: sonst rot mit „Dienst nicht erreichbar“ und URL)", () => {
    test.setTimeout(4 * 60_000);
    const url = dienstUrl();
    const run = probe(url);

    // K2: nicht erreichbar heißt rot, mit klarer Meldung und der URL; nie übersprungen.
    if (/nicht erreichbar/.test(run.stderr)) {
      throw new Error(`Dienst nicht erreichbar: ${url} (Voraussetzung: Embedding-Dienst ausgerollt, lokal siehe deploy/local/embedding/README.md). Probe: ${run.stderr.trim()}`);
    }
    expect(run.code, `Probe gegen ${url} endet mit Exit ${run.code}\n${run.stdout}${run.stderr}`).toBe(0);

    // K1: Beispiel-Embedding mit Modell-ID, Dimension und Anzahl; nie Vektorwerte.
    expect(run.stdout).toContain("Modell-ID: bge-m3-int8:1024");
    expect(run.stdout).toMatch(/^Dimension: 1024$/m);
    expect(run.stdout).toMatch(/^Anzahl: 2$/m);
    expect(run.stdout).toMatch(/^Dauer: \d+ ms$/m);
    expect(run.stdout).not.toMatch(/-?\d+\.\d{3,}/);

    // K3: nichts übrig.
    expect(run.uebrig).toEqual([]);
  });

  test("@t692 K1 Vorbedingung: ohne oder mit leerer bzw. ungültiger PLAYWRIGHT_EMBEDDING_URL bricht der Fall mit verständlicher Meldung ab", () => {
    for (const env of [{}, { PLAYWRIGHT_EMBEDDING_URL: "" }, { PLAYWRIGHT_EMBEDDING_URL: "   " }]) {
      expect(() => dienstUrl(env)).toThrow(/PLAYWRIGHT_EMBEDDING_URL is not set\..*http:\/\/<embedding-host>:7997.*see apps\/app\/e2e\/README\.md/);
    }
    for (const value of ["kein-url", "embedding.example.test:7997", "ftp://embedding.example.test:7997"]) {
      let message = "";
      try {
        dienstUrl({ PLAYWRIGHT_EMBEDDING_URL: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/PLAYWRIGHT_EMBEDDING_URL is not a valid http\(s\) URL\..*http:\/\/<embedding-host>:7997/);
      // The message never repeats the value (it would name the host).
      expect(message).not.toContain(value);
    }
    expect(dienstUrl({ PLAYWRIGHT_EMBEDDING_URL: " http://127.0.0.1:7997 " })).toBe("http://127.0.0.1:7997");
  });

  test("@t692 K2 Kontrolle: ohne lauschenden Port meldet die Probe „nicht erreichbar“ mit Host und Port, Exit 1, nichts übrig", async () => {
    test.setTimeout(4 * 60_000);
    const port = await freierPort();
    const run = probe(`http://127.0.0.1:${port}`);
    expect(run.code, run.stdout + run.stderr).toBe(1);
    expect(run.stderr).toContain(`Embedding-Dienst nicht erreichbar (127.0.0.1:${port})`);
    expect(run.stdout).toBe("");
    expect(run.uebrig).toEqual([]);
  });
});
