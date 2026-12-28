/**
 * Ticket #698 — Server-Zeilen der Wiki-Abnahme: K3b, K4f, K6b, K9b, K10d. Je Zeile ein Fall mit dem Tag @t698; die Zeile steht
 * im Titel (`@t698 K10d …`), `scripts/wiki-abnahme/e2e-bericht.ts` liest den JSON-Bericht des Laufs und macht daraus
 * grün / rot / nicht messbar je Zeile (`bun run wiki:abnahme --e2e-bericht <datei>`).
 *
 * Zwei Orte:
 *  - Lokal und in CI (`playwright.wiki-abnahme-t698.config.ts`, `PLAYWRIGHT_T698_LOKAL=1`): eigener Server, Referenzbestand und
 *    Lastbestand (1.000 Seiten, Generator in `wiki-abnahme-t698-paths.ts`). Hier ist nichts „nicht messbar“: Fehlt etwas, ist der
 *    Fall rot, nie übersprungen (der CI-Schritt zählt strikt, keine Übersprünge).
 *  - Testsystem (`playwright.testsystem.config.ts`, `PLAYWRIGHT_BASE_URL`): gemessen wird, was der Bestand dort hergibt. Fehlt die
 *    Wiki-Konfiguration oder der Bestand, endet der Fall nie als bestanden, sondern übersprungen mit der Anmerkung
 *    `nicht-messbar` und dem Grund (auch auf stdout: `NICHT MESSBAR …`). Der Nachtlauf zählt einen Übersprung nicht als rot; deshalb
 *    führt seine Zusammenfassung diese Fälle mit Grund gesondert auf (`scripts/qa/e2e-regression-issues.ts`).
 *
 * Schwellen stehen fest in dieser Datei (K10d: p95 ≤ 500 ms bei 1.000 Seiten, 20 Läufe) und werden nie aus dem Lauf abgeleitet.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FREMDER_EMAIL, LAST_SEITEN, PRUEFER_EMAIL, REFERENZ_SEITEN, T698_LAST, T698_REFERENZ, T698_ROOT, T698_VORSCHLAEGE, leereVorschlaege, zeigeAuf,
} from "./wiki-abnahme-t698-paths";

const lokal = process.env.PLAYWRIGHT_T698_LOKAL === "1";
const freigegeben = (process.env.PLAYWRIGHT_T698_FREIGEGEBENE_BEREICHE ?? "").split(",").map((b) => b.trim()).filter(Boolean);
const here = path.dirname(fileURLToPath(import.meta.url));

/** Höchstwert K10d aus der Freigabe (#698): p95 von /api/wiki ≤ 500 ms bei 1.000 Seiten, 20 Läufe. */
const K10D_GRENZE_MS = 500;
const K10D_LAEUFE = 20;

interface WikiAntwort {
  enabled?: boolean;
  status?: { pageCount: number };
  pages?: Array<{
    path: string;
    title: string;
    previews: Array<{ reference: { target: string; kind: string }; availability: string }>;
    citations: Array<{ id: string; unknown: boolean; drifted: boolean; sourceState?: string }>;
  }>;
}

/** Kein Messwert möglich: lokal ist das ein roter Fall, am Testsystem ein Übersprung mit Grund (nie „bestanden“). */
function nichtMessbar(grund: string): never {
  if (lokal) throw new Error(`Grundlage fehlt im eigenen Lauf: ${grund}`);
  const info = test.info();
  info.annotations.push({ type: "nicht-messbar", description: grund });
  console.log(`NICHT MESSBAR ${info.title}: ${grund}`);
  test.skip(true, `nicht messbar — ${grund}`);
  throw new Error("unerreichbar");
}

const messwert = (text: string) => {
  test.info().annotations.push({ type: "messwert", description: text });
  console.log(`MESSWERT ${test.info().title}: ${text}`);
};

async function leseWiki(request: APIRequestContext): Promise<{ antwort: WikiAntwort; text: string }> {
  const response = await request.get("/api/wiki");
  if (response.status() === 404) nichtMessbar("Wiki am System nicht aktiviert (BLOOMMD_WIKI_PUBLIC und BLOOMMD_WIKI_DIR fehlen, /api/wiki antwortet 404)");
  const text = await response.text();
  expect(response.status(), `/api/wiki: ${text.slice(0, 200)}`).toBe(200);
  return { antwort: JSON.parse(text) as WikiAntwort, text };
}

const istReferenz = (a: WikiAntwort) => a.pages?.length === REFERENZ_SEITEN && a.pages.some((p) => p.path === "konzepte/kompostierung.md");

const sha = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const bereichVon = (pfad: string) => (pfad.includes("/") ? pfad.split("/")[0]! : "");

test.describe("@t698 Server-Zeilen der Wiki-Abnahme", () => {
  test("@t698 K3b Fälle @t531–@t537 sind vorhanden und zählen (grün/rot steht im Bericht dieser Fälle)", () => {
    // Die Fälle selbst laufen in derselben Konfiguration; hier steht nur die Zählung, die der Bericht strikt prüft.
    const soll: Record<string, [string, number]> = {
      t531: ["wiki-reviewers-t531.spec.ts", 7],
      t532: ["wiki-verification-t532.spec.ts", 3],
      t533: ["wiki-proposals-t533-cli.spec.ts", 4],
      t534: ["wiki-sources-refresh-t534.spec.ts", 8],
      t535: ["wiki-ohne-quelle-t535.spec.ts", 7],
      t537: ["wiki-lint-code-t537.spec.ts", 5],
    };
    for (const [ticket, [datei, anzahl]] of Object.entries(soll)) {
      const quelle = readFileSync(path.join(here, datei), "utf8");
      const gefunden = (quelle.match(new RegExp(`^\\s*test\\(\\s*"@${ticket} `, "gm")) ?? []).length;
      expect(gefunden, `${datei}: Fälle @${ticket}`).toBe(anzahl);
    }
    expect(existsSync(path.join(here, "wiki-proposals-t533.spec.ts")), "@t533 K1–K3 (Review-Ansicht)").toBe(true);
    messwert("6 Spec-Dateien mit 34 Fällen @t531–@t537 (ohne @t536: kein E2E-Fall, K3a deckt ihn) plus @t533 K1–K3 mit eigener Config");
  });

  test("@t698 K6b Crawl von /wiki: 0 defekte Verweise, 0 unbekannte oder veränderte Quellen", async ({ page, request }) => {
    const { antwort } = await leseWiki(request);
    const seiten = antwort.pages ?? [];
    if (seiten.length > 200) nichtMessbar(`Bestand mit ${seiten.length} Seiten; der Crawl gilt dem Referenzbestand (${REFERENZ_SEITEN} Seiten)`);
    if (!lokal && !istReferenz(antwort)) nichtMessbar(`Referenzbestand fehlt (${seiten.length} Seiten statt ${REFERENZ_SEITEN}, Seite konzepte/kompostierung.md nicht gefunden)`);
    const defekt: string[] = [];
    for (const seite of seiten) {
      for (const vorschau of seite.previews) if (vorschau.availability === "missing" || vorschau.availability === "unsafe") defekt.push(`${seite.path}: ${vorschau.reference.target} (${vorschau.availability})`);
      for (const zitat of seite.citations) {
        if (zitat.unknown) defekt.push(`${seite.path}: Quelle ${zitat.id} unbekannt`);
        if (zitat.drifted || zitat.sourceState === "changed" || zitat.sourceState === "missing") defekt.push(`${seite.path}: Quelle ${zitat.id} ${zitat.sourceState ?? "verändert"}`);
      }
    }
    // Die Ansicht lädt, und kein Verweis steht dort als fehlend oder unsicher.
    await page.goto("/wiki");
    await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("wiki-reference-missing")).toHaveCount(0);
    await expect(page.getByTestId("wiki-reference-unsafe")).toHaveCount(0);
    messwert(`${defekt.length} defekt (${seiten.length} Seiten, ${seiten.reduce((s, p) => s + p.previews.length, 0)} Verweise, ${seiten.reduce((s, p) => s + p.citations.length, 0)} Zitate)`);
    expect(defekt, defekt.join("\n")).toEqual([]);
  });

  test("@t698 K9b /api/wiki, /api/wiki/proposals und Wiki-Ansicht: 0 Lecks außerhalb der freigegebenen Bereiche", async ({ page, request }) => {
    const { antwort, text } = await leseWiki(request);
    if (freigegeben.length === 0) nichtMessbar("PLAYWRIGHT_T698_FREIGEGEBENE_BEREICHE fehlt (Bereiche, die der Server freigibt, Komma getrennt oder *)");
    const seiten = antwort.pages ?? [];
    expect(seiten.length, "ohne Seiten wäre „kein Leck“ leer bestanden").toBeGreaterThan(0);
    const lecks: string[] = [];
    if (!freigegeben.includes("*")) for (const seite of seiten) if (!freigegeben.includes(bereichVon(seite.path))) lecks.push(`/api/wiki: ${seite.path}`);
    // Gegenprobe am Referenzbestand: Pfade und Titel der nicht freigegebenen Bereiche stehen nirgends in der Antwort.
    const fremd = ["ablaeufe/", "glossar/", "learnings/", "Ernte planen", "Werkzeugausgabe", "Schneckenschutz"];
    if (istReferenz(antwort) || (lokal && !freigegeben.includes("*"))) for (const spur of fremd) if (text.includes(spur)) lecks.push(`/api/wiki: Spur „${spur}“`);
    const ohneSitzung = await request.get("/api/wiki/proposals");
    if (![401, 404].includes(ohneSitzung.status())) lecks.push(`/api/wiki/proposals ohne Sitzung: Status ${ohneSitzung.status()}`);
    await page.goto("/wiki");
    await expect(page.getByTestId("wiki-search")).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState("networkidle");
    const ansicht = await page.content();
    if (!freigegeben.includes("*")) for (const spur of fremd) if (ansicht.includes(spur)) lecks.push(`Wiki-Ansicht: Spur „${spur}“`);
    messwert(`${lecks.length} Lecks (${seiten.length} Seiten in /api/wiki, freigegeben: ${freigegeben.join(",")})`);
    expect(lecks, lecks.join("\n")).toEqual([]);
  });

  test("@t698 K4f App-Kanal: Vorschläge ohne Quelle, ohne Prüferrecht oder auf geänderter Seite werden abgelehnt, ein gültiger geht durch", async ({ request, baseURL }) => {
    if (!lokal) nichtMessbar("Der Server braucht Zugriff auf den Vorschlagsordner und das Wiki-Verzeichnis, um Vorschläge anzulegen (BLOOMMD_WIKI_PROPOSALS_DIR); ein fremdes Testsystem bietet das nicht");
    const origin = baseURL!;
    const einloggen = async (email: string) => {
      const response = await request.post("/api/auth/login", { headers: { origin }, form: { email, password: "E2E-Wiki-t698-Passwort!", next: "/wiki" }, maxRedirects: 0 });
      expect(response.status(), `Anmeldung ${email}`).toBe(303);
    };
    const lese = (datei: string) => readFileSync(path.join(T698_REFERENZ, datei), "utf8");
    const alles = (): Record<string, string> => {
      const stand: Record<string, string> = {};
      const gehe = (ordner: string) => {
        for (const eintrag of readdirSync(path.join(T698_REFERENZ, ordner), { withFileTypes: true })) {
          const rel = path.posix.join(ordner, eintrag.name);
          if (eintrag.isDirectory()) gehe(rel);
          else stand[rel] = lese(rel);
        }
      };
      gehe("");
      return stand;
    };
    const vorschlag = (aenderungen: Array<{ path: string; content: string; beforeHash: string | null }>): string => {
      const id = randomUUID();
      const record = {
        version: 1, id, createdAt: "2026-12-03T10:00:00.000Z", status: "open",
        changes: aenderungen.map((c) => ({ ...c, reason: "t698", afterHash: sha(c.content) })),
      };
      writeFileSync(path.join(T698_VORSCHLAEGE, `${id}.json`, ), JSON.stringify(record), "utf8");
      return id;
    };
    const freigeben = (id: string) => request.post(`/api/wiki/proposals/${id}/approve`, { headers: { origin } });
    const eintraegeLog = () => (lese("log.md").match(/^(?:## |- )/gm) ?? []).length;
    /** `index.md` ohne generierten Block; `updated:` zählt nur dann nicht, wenn der Block sich ändert (Entscheid #751). */
    const indexAussen = (inhalt: string, blockGeaendert: boolean) => {
      const ohne = inhalt.replace(/<!-- bloommd:index:start -->[\s\S]*?<!-- bloommd:index:end -->/, "BLOCK");
      return blockGeaendert ? ohne.replace(/^updated:.*$/m, "updated: *") : ohne;
    };

    const sicherung = path.join(T698_ROOT, "sicherung-k4f");
    rmSync(sicherung, { recursive: true, force: true });
    cpSync(T698_REFERENZ, sicherung, { recursive: true });
    leereVorschlaege();
    const befunde: string[] = [];
    try {
      // K4a Seite ohne Quelle: abgelehnt, Wiki byte-gleich, Vorschlag bleibt offen.
      await einloggen(PRUEFER_EMAIL);
      const stand0 = alles();
      const ohneQuelle = vorschlag([{ path: "konzepte/t698-ohne-quelle.md", content: "---\ntype: concept\n---\n# Ohne Quelle\n", beforeHash: null }]);
      const a = await freigeben(ohneQuelle);
      if (a.status() !== 422) befunde.push(`K4a ohne Quelle: Status ${a.status()} statt 422`);
      if (JSON.stringify(alles()) !== JSON.stringify(stand0)) befunde.push("K4a ohne Quelle: Wiki verändert");
      if (!existsSync(path.join(T698_VORSCHLAEGE, `${ohneQuelle}.json`)) || JSON.parse(readFileSync(path.join(T698_VORSCHLAEGE, `${ohneQuelle}.json`), "utf8")).status !== "open") befunde.push("K4a ohne Quelle: Vorschlag nicht mehr offen");

      // K4b Name außerhalb der Prüferliste: 403, Wiki byte-gleich.
      const mitQuelle = "---\ntype: concept\ntitle: T698 Neu\nsources:\n  - id: q-kompost\n    resource: kompost-leitfaden.md\n---\n# T698 Neu\n\nErfundener Text.\n";
      await einloggen(FREMDER_EMAIL);
      const fremd = vorschlag([{ path: "konzepte/t698-neu.md", content: mitQuelle, beforeHash: null }]);
      const b = await freigeben(fremd);
      if (b.status() !== 403) befunde.push(`K4b Prüfer nicht gelistet: Status ${b.status()} statt 403`);
      if (JSON.stringify(alles()) !== JSON.stringify(stand0)) befunde.push("K4b Prüfer nicht gelistet: Wiki verändert");

      // K4c Seite nach dem Vorschlag geändert: 409, Wiki byte-gleich (die Änderung der Seite bleibt, sie gehört zum Aufbau).
      await einloggen(PRUEFER_EMAIL);
      const saatgut = "konzepte/saatgut.md";
      const alt = lese(saatgut);
      const veraltet = vorschlag([{ path: saatgut, content: `${alt}\nVorschlag.\n`, beforeHash: sha(alt) }]);
      writeFileSync(path.join(T698_REFERENZ, saatgut), `${alt}\nAndere Änderung.\n`, "utf8");
      const stand1 = alles();
      const c = await freigeben(veraltet);
      if (c.status() !== 409) befunde.push(`K4c Seite geändert: Status ${c.status()} statt 409`);
      if (JSON.stringify(alles()) !== JSON.stringify(stand1)) befunde.push("K4c Seite geändert: Wiki verändert");
      writeFileSync(path.join(T698_REFERENZ, saatgut), alt, "utf8");

      // K4d/K4e Gültiger Vorschlag eines gelisteten Prüfers: geschrieben, index.md außerhalb des Blocks gleich, ein Logeintrag je Apply.
      const indexVorher = lese("index.md");
      const logVorher = eintraegeLog();
      const gueltig = vorschlag([{ path: "konzepte/t698-neu.md", content: mitQuelle, beforeHash: null }]);
      const d = await freigeben(gueltig);
      if (d.status() !== 200) befunde.push(`K4 gültig: Status ${d.status()} statt 200 (${(await d.text()).slice(0, 160)})`);
      else {
        if (!existsSync(path.join(T698_REFERENZ, "konzepte/t698-neu.md"))) befunde.push("K4 gültig: Seite nicht geschrieben");
        const indexNachher = lese("index.md");
        const blockGeaendert = indexVorher.match(/<!-- bloommd:index:start -->[\s\S]*?<!-- bloommd:index:end -->/)?.[0] !== indexNachher.match(/<!-- bloommd:index:start -->[\s\S]*?<!-- bloommd:index:end -->/)?.[0];
        if (indexAussen(indexVorher, blockGeaendert) !== indexAussen(indexNachher, blockGeaendert)) befunde.push("K4d index.md außerhalb des generierten Blocks verändert");
        if (eintraegeLog() !== logVorher + 1) befunde.push(`K4e log.md: ${eintraegeLog() - logVorher} neue Einträge statt 1`);
      }
    } finally {
      rmSync(T698_REFERENZ, { recursive: true, force: true });
      cpSync(sicherung, T698_REFERENZ, { recursive: true });
      rmSync(sicherung, { recursive: true, force: true });
      leereVorschlaege();
    }
    messwert(`${befunde.length} Abweichungen (K4a–c Ablehnungen, K4d index.md, K4e log.md über /api/wiki/proposals)`);
    expect(befunde, befunde.join("\n")).toEqual([]);
  });

  test("@t698 K10d /api/wiki p95 ≤ 500 ms bei 1.000 Seiten (20 Läufe)", async ({ request }) => {
    if (lokal) zeigeAuf(T698_LAST);
    try {
      const { antwort } = await leseWiki(request);
      const zahl = antwort.status?.pageCount ?? antwort.pages?.length ?? 0;
      if (zahl !== LAST_SEITEN) nichtMessbar(`Lastbestand fehlt: ${zahl} Seiten statt ${LAST_SEITEN}`);
      const zeiten: number[] = [];
      for (let i = 0; i < K10D_LAEUFE; i += 1) {
        const start = performance.now();
        const response = await request.get("/api/wiki");
        const body = await response.body();
        zeiten.push(performance.now() - start);
        expect(response.status(), `Lauf ${i + 1}`).toBe(200);
        expect(body.length, `Lauf ${i + 1}: Antwort leer`).toBeGreaterThan(1000);
      }
      const sortiert = [...zeiten].sort((a, b) => a - b);
      const p95 = sortiert[Math.ceil(0.95 * sortiert.length) - 1]!;
      messwert(`p95 ${p95.toFixed(0)} ms (Median ${sortiert[Math.floor(sortiert.length / 2)]!.toFixed(0)} ms, ${K10D_LAEUFE} Läufe, ${zahl} Seiten; Grenze ${K10D_GRENZE_MS} ms)`);
      expect(p95, `p95 ${p95.toFixed(0)} ms über ${K10D_GRENZE_MS} ms`).toBeLessThanOrEqual(K10D_GRENZE_MS);
    } finally {
      if (lokal) zeigeAuf(T698_REFERENZ);
    }
  });
});
